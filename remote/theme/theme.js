// Fernsteuerungs-Fenster (MeshCentral 1.2.5, default3): Bildeinstellungen, Thema, Marke und
// automatisches Verbinden. remote/emha-init.sh legt die Datei als theme-pack/emha/public/scripts/
// theme.js ab; MeshCentral bindet sie im <head> ein, also VOR startup() (body onload), das die
// Bildeinstellungen und den Nachtmodus aus localStorage liest.
//
// Nur MeshCentral-eigene Schlüssel und Funktionen; fehlt etwas (anderes MeshCentral), passiert
// nichts — das Fenster funktioniert dann wie ohne diese Datei.
(function () {
  "use strict";

  function store(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* privater Modus: dann MeshCentrals Vorgaben */ }
  }
  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  // 1. Bild: immer höchste Qualität, volle Größe, schnellste Bildrate (Nutzerwunsch 2026-10-01).
  //    Werte wie im Einstellungsdialog: Qualität 1–100 (100 nur mit allowHighQualityDesktop,
  //    Vorgabe an), Skalierung 1024 = 100 %, Bildrate 50 ms = „Schnell“. Was der Techniker im
  //    Dialog ändert, gilt bis zum nächsten Öffnen des Fensters.
  var DESKTOP = { quality: 100, scaling: 1024, framerate: 50 };
  var MESH_DEFAULTS = {
    encoding: 2, showfocus: false, showmouse: true, showcad: true, localkeymap: false,
    swapmouse: false, remotekeymap: false, autoclipboard: false, autolock: false, agentencoding: 4,
  };
  var saved = {};
  try { saved = JSON.parse(read("desktopsettings") || "{}") || {}; } catch (e) { saved = {}; }
  var merged = {};
  [MESH_DEFAULTS, saved, DESKTOP].forEach(function (o) { for (var k in o) merged[k] = o[k]; });
  store("desktopsettings", JSON.stringify(merged));

  // 2. Hell/Dunkel wie in den Apps: Cookie emha_theme auf der Basisdomain (shared/theme.js).
  //    MeshCentral (getstore/setNightMode): nightMode "1" dunkel, "2" hell, "0" wie das System.
  var theme = (document.cookie.match(/(?:^|; )emha_theme=([^;]*)/) || [])[1];
  if (theme === "dark" || theme === "light") store("nightMode", theme === "dark" ? "1" : "2");

  var STATE = { 0: "disconnected", 1: "connecting", 2: "connecting", 3: "connected", 4: "connected" };

  function markState(id, state) {
    var el = document.getElementById(id);
    if (el) el.setAttribute("data-emha-state", STATE[state] || "disconnected");
  }

  // MeshCentral meldet Zustände über globale Funktionen; umhüllen statt ersetzen.
  function wrap(name, statusId) {
    var orig = window[name];
    if (typeof orig !== "function" || orig.emhaWrapped) return;
    var fn = function (x, state) {
      var r = orig.apply(this, arguments);
      markState(statusId, state);
      return r;
    };
    fn.emhaWrapped = true;
    window[name] = fn;
  }

  function visible(id) {
    var el = document.getElementById(id);
    return !!(el && el.offsetParent !== null);
  }

  // 3. Marke, Gerät und „Fernsteuerung“ links in der Kopfleiste der offenen Ansicht.
  var HEADS = { p11: "#deskarea1", p12: "#termTable .areaHead", p13: "#p13toolbar .areaHead" };
  function brand() {
    var node = window.currentNode;
    var view = ["p11", "p12", "p13"].filter(visible)[0];
    var bar = view ? document.querySelector(HEADS[view]) : null;
    if (!bar || !node || !bar.firstElementChild) return false;
    var box = document.getElementById("emha-brand-" + view);
    if (!box) {
      box = document.createElement("div");
      box.id = "emha-brand-" + view;
      box.className = "emha-brand";
      var img = document.createElement("img");
      img.alt = "";
      img.onerror = function () { img.remove(); }; // kein Logo in shared/branding
      img.src = "emha/logo.svg";
      var text = document.createElement("div");
      text.className = "emha-brand-text";
      var dev = document.createElement("span");
      dev.className = "emha-brand-device";
      var sub = document.createElement("span");
      sub.className = "emha-brand-sub";
      sub.textContent = "Fernsteuerung";
      text.appendChild(dev);
      text.appendChild(sub);
      box.appendChild(img);
      box.appendChild(text);
      bar.firstElementChild.insertBefore(box, bar.firstElementChild.firstChild);
    }
    box.querySelector(".emha-brand-device").textContent = node.name || "";
    box.title = node.name || "";
    return true;
  }

  // 4. Gleich verbinden: doku öffnet das Fenster nur, wenn der Techniker „Aufschalten“ (bzw.
  //    Konsole/Dateien) gewählt hat — ein zweiter Klick auf „Verbinden“ ist überflüssig. Einmal je
  //    Fenster, erst wenn MeshCentral den Knopf freigibt (Gerät online, Rechte geladen).
  var VIEWS = [
    { view: "p11", button: "connectbutton1", busy: function () { return window.desktop != null; } },
    { view: "p12", button: "connectbutton2", busy: function () { return window.terminal != null; } },
    { view: "p13", button: "p13Connect", busy: function () { return window.files != null; } },
  ];
  var connected = false;
  function autoConnect() {
    if (connected) return true;
    for (var i = 0; i < VIEWS.length; i++) {
      var v = VIEWS[i];
      if (!visible(v.view)) continue;
      var b = document.getElementById(v.button);
      if (!b || b.disabled || !visible(v.button)) return false;
      connected = true;
      // Für Prüfskripte: wann und in welcher Ansicht automatisch verbunden wurde.
      document.documentElement.setAttribute("data-emha-autoconnect", v.view + (v.busy() ? ":schon-verbunden" : ""));
      if (!v.busy()) b.click();
      return true;
    }
    return false;
  }

  window.addEventListener("load", function () {
    wrap("onDesktopStateChange", "deskstatus");
    wrap("onTerminalStateChange", "termstatus");
    wrap("onFilesStateChange", "p13Status");
    var started = Date.now();
    var timer = setInterval(function () {
      var branded = brand();
      var done = autoConnect();
      // Nach 30 s aufgeben (Gerät offline: dann klickt der Techniker selbst, sobald es da ist).
      if ((branded && done) || Date.now() - started > 30000) clearInterval(timer);
    }, 250);
  });
})();
