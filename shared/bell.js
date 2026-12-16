// ============================================================================
// Glocke der App-Shell — „Heute" und „Posteingang" (Heute-Runde 2026-09-26)
// ============================================================================
//
// Ein Knopf neben der Suche, auf jeder Seite mit Shell. Er zeigt eine Zahl und öffnet ein Panel
// mit zwei Reitern. Die Zahl (Design-Audit RA-04, 2026-12-16): Fälliges (überfällig + heute fällig,
// Kritisch/Warnung) rot, bei Überfälligem mit „!“ davor; gibt es nichts Fälliges, zählt sie das
// Ungelesene in neutralem Grau. Ungelesenes neben Fälligem zeigt ein neutraler Punkt, nie eine rote
// Summe. Den vollen Inhalt trägt das aria-label.
//
//   Heute        Was jetzt reißt oder gleich fällig wird, quer über alle Apps
//                (GET /api/console/today, derselbe Fan-out wie die Attention
//                Queue des Dashboards, nach Fälligkeit geschnitten). Je Eintrag:
//                Öffnen (Deep-Link), Aktionen des Moduls (ebenfalls Links),
//                Quittieren und Zurückstellen (1 Stunde / morgen 8 Uhr / nächste
//                Woche) — beides ist der eigene Anzeigezustand, zentral im
//                Kundenstamm; erledigt wird in der App.
//   Posteingang  Persönliche Meldungen (mir zugewiesen, Kundenantwort, Alarm …),
//                gesteuert über die Benachrichtigungs-Vorgaben in settings, Kanal
//                „In der App". Gelesen/ungelesen.
//
// Geladen von app-shell.js (wie mobile.js), sichtbar erst, wenn die Console-API
// antwortet — im statischen Modus der Shell gibt es keine Glocke, statt einer,
// die immer „nicht verfügbar" sagt.
//
// Tastatur: Tab erreicht den Knopf; Alt+Umschalt+N öffnet und schließt von
// überall. Im Panel: Pfeiltasten zwischen den Reitern, Escape schließt, der
// Fokus geht zurück auf den Knopf (stackDialog.trap aus shared/dialog.js).
//
// SICHERHEIT: alle Texte kommen aus fremden Apps und werden mit textContent
// gesetzt, nie als HTML. Links nur http(s) (safeUrl). Die Glocke führt in einem
// Modul nichts aus — Quittieren/Zurückstellen ändern nur den eigenen Zustand.
// ============================================================================
(function (root) {
  "use strict";

  // Was das Abzeichen am Knopf zeigt — reine Rechnung ohne DOM (Test: shared/bell.test.js).
  //   text    Zahl im Abzeichen ("" = ausgeblendet), höchstens "99+"
  //   due     true: die Zahl zählt Fälliges (rot), false: Ungelesenes (neutral)
  //   overdue true: es ist etwas überfällig („!“ vor der Zahl)
  //   dot     true: neben der Fälligkeitszahl gibt es zusätzlich Ungelesenes (neutraler Punkt)
  function badgeState(state) {
    const unread = Math.max(0, Number(state && state.unread) || 0);
    const d = (state && state.due) || null;
    const overdue = d ? Math.max(0, Number(d.overdue) || 0) : 0;
    const due = d ? overdue + Math.max(0, Number(d.today) || 0) : 0;
    const n = due > 0 ? due : unread;
    let text = String(n);
    if (n === 0) text = "";
    else if (n > 99) text = "99+";
    return { text, due: due > 0, overdue: overdue > 0, dot: due > 0 && unread > 0 };
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { badgeState };
    return;
  }
  if (root.stackBell) return;

  const POLL_MS = 60000;
  // Höchstens eine Zählerabfrage je MIN_GAP_MS: Seitenwechsel (Neuladen in Apps ohne Router), der
  // Sichtbarkeitswechsel und der Takt fragten sonst doppelt. Die letzte Antwort liegt in der
  // sessionStorage und gilt für alle Seiten des Tabs, so kostet ein Seitenaufruf meist keine Anfrage.
  const MIN_GAP_MS = 20000;
  const CACHE_KEY = "stack-bell-count";
  // Das Panel lädt „Heute" und den Posteingang nur neu, wenn die letzte Antwort älter ist —
  // schnelles Öffnen und Schließen soll keine Anfragen (und keine 429) produzieren.
  const PANEL_FRESH_MS = 30000;
  const SHORTCUT = { key: "n", label: "Alt+Umschalt+N", aria: "Alt+Shift+N" };
  const SEVERITY = {
    critical: { word: "Kritisch", glyph: "!", cls: "badge-danger" },
    warning: { word: "Warnung", glyph: "!", cls: "badge-warn" },
    info: { word: "Hinweis", glyph: "i", cls: "badge-info" },
  };
  const KIND_WORDS = { sla: "SLA", frist: "Frist", alarm: "Alarm", runbook: "Runbook", pruefung: "Prüfung", eingang: "Eingang", abgleich: "Abgleich" };
  // Design-Runde 2, Paket d2-klein: „Heute" gruppierte bisher nach Fälligkeit (Überfällig/Heute
  // fällig/Nächste 48 Stunden, siehe BUCKETS weiter oben in der Git-Historie). Jetzt nach Schwere
  // (Kritisch/Warnung/Hinweis) — die Fälligkeit steht weiter in jeder Zeile (dueText() in
  // todayRow()), nur die Gruppierung selbst ist jetzt die Schwere. Reihenfolge = Dringlichkeit.
  const SEVERITY_GROUPS = ["critical", "warning", "info"];
  const GROUP_LIMIT = 5;
  const SNOOZE = [
    { key: "1h", label: "1 Stunde" },
    { key: "tomorrow", label: "Morgen 8 Uhr" },
    { key: "week", label: "Nächste Woche" },
  ];
  const BELL_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.7 21a2 2 0 0 1-3.4 0"></path></svg>';
  const CLOSE_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

  let button = null;
  let countEl = null;
  let dotEl = null; // neutraler Punkt: Ungelesenes neben einer Fälligkeitszahl
  let live = null;
  let panel = null;
  let backdrop = null;
  let started = false;
  let pollTimer = null;
  let pollingOff = false; // nach 401/403/404/503: Console gibt es hier (noch) nicht — Ruhe
  let todayLoadedAt = 0;
  let inboxLoadedAt = 0;
  let panelLive = null; // Live-Region IM Dialog (aria-modal blendet alles außerhalb aus)
  let panelBody = null;
  let lastUnread = null;
  let tab = "today"; // today | inbox
  let filter = "all"; // all | mine | customer
  let todayData = null; // Antwort von /today
  let todayState = "idle"; // idle | loading | ready | error
  let inboxData = { items: [], hasMore: false, unread: 0 };
  let inboxState = "idle";
  let bell = { unread: 0, due: null };
  let parkedOpen = new Set(); // aufgeklappte Blöcke „Quittiert"/„Zurückgestellt" über ein Neuzeichnen hinweg
  let expandedGroups = new Set(); // Schwere-Gruppen mit „Alle anzeigen" aufgeklappt (mehr als GROUP_LIMIT)

  // --- Hilfen ---------------------------------------------------------------
  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = String(text);
    return el;
  }
  function safeUrl(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try {
      const u = new URL(raw, location.origin);
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
    } catch (err) {
      return null;
    }
  }
  // Wie api() in app-shell.js: Weiterleitung auf die Anmeldung heißt „Sitzung
  // abgelaufen" — dann nichts anzeigen statt HTML als JSON zu lesen. Das
  // Neuladen übernimmt die Shell bei ihrer nächsten eigenen Anfrage.
  async function api(path, options) {
    const opts = Object.assign({ credentials: "same-origin", redirect: "manual" }, options || {});
    opts.headers = Object.assign({ Accept: "application/json" }, opts.headers || {});
    if (opts.body && typeof opts.body !== "string") {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    if (res.type === "opaqueredirect" || res.status === 0) throw new Error("session");
    if (!res.ok) {
      const err = new Error("http-" + res.status);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }
  function moduleName(slug) {
    const names = window.stack && window.stack.appNames;
    if (names && Object.prototype.hasOwnProperty.call(names, slug)) return names[slug];
    return slug || "";
  }
  function settingsUrl() {
    try {
      if (window.stack && typeof window.stack.url === "function") return window.stack.url("settings") + "/#/konto";
    } catch (err) {
      /* ohne links.js kein Link */
    }
    return null;
  }
  const timeFmt = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });
  const dayFmt = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });
  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }
  function spanWord(ms) {
    const min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return min + " Min.";
    const h = Math.round(min / 60);
    if (h < 48) return h + " Std.";
    const d = Math.round(h / 24);
    return d + (d === 1 ? " Tag" : " Tagen");
  }
  // Fälligkeit als Wort, in der Zeitzone des Browsers.
  function dueText(iso, now) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "";
    const d = new Date(t);
    if (t < now) return "Überfällig seit " + spanWord(now - t);
    if (t - now < 60 * 60000) return "Fällig in " + spanWord(t - now);
    const today = new Date(now);
    if (sameDay(d, today)) return "Fällig heute " + timeFmt.format(d);
    const tomorrow = new Date(now + 86400000);
    if (sameDay(d, tomorrow)) return "Fällig morgen " + timeFmt.format(d);
    return "Fällig " + dayFmt.format(d) + " " + timeFmt.format(d);
  }
  function ageText(iso, now) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "";
    if (now - t < 60000) return "gerade eben";
    return "vor " + spanWord(now - t);
  }
  function untilText(iso) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "";
    const d = new Date(t);
    const now = new Date();
    if (sameDay(d, now)) return "bis heute " + timeFmt.format(d);
    if (sameDay(d, new Date(Date.now() + 86400000))) return "bis morgen " + timeFmt.format(d);
    return "bis " + dayFmt.format(d) + " " + timeFmt.format(d);
  }

  // --- Knopf und Zähler -----------------------------------------------------
  // Design-Runde 2: der Zähler an der Glocke soll nur Kritisch+Warnung zeigen, Hinweise nicht (die
  // sind nicht dringend genug für den roten Punkt). /api/console/bell liefert dafür seit der
  // Nachbesserung d2-fix `due.severe` (overdue/today, nur Kritisch+Warnung, siehe
  // customers/lib/console/today.js). dueFromBell() unten liest bevorzugt dieses Feld; fehlt es
  // (alter Server-Stand), fällt es auf severeDue() der zuletzt geladenen „Heute"-Einträge zurück.
  function severeDue(items) {
    const c = { overdue: 0, today: 0 };
    (items || []).forEach((i) => {
      if (i.state !== "open" || (i.severity !== "critical" && i.severity !== "warning")) return;
      if (i.bucket === "overdue") c.overdue += 1;
      else if (i.bucket === "today") c.today += 1;
    });
    return c;
  }
  // Formt die Antwort von /api/console/bell auf bell.due: overdue/today nur Kritisch+Warnung.
  function dueFromBell(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.severe && typeof raw.severe === "object") {
      return { overdue: raw.severe.overdue || 0, today: raw.severe.today || 0, soon: raw.soon, degraded: raw.degraded };
    }
    // Fallback für einen Server ohne `severe` (alter Stand): aus den zuletzt geladenen "Heute"-
    // Einträgen nachschärfen, falls das Panel schon einmal geöffnet war.
    if (todayData && Array.isArray(todayData.items)) {
      const sev = severeDue(todayData.items);
      return { overdue: sev.overdue, today: sev.today, soon: raw.soon, degraded: raw.degraded };
    }
    return raw;
  }
  function describe() {
    const parts = [];
    parts.push((bell.unread || 0) + " ungelesen");
    if (bell.due) {
      parts.push(bell.due.overdue + " überfällig");
      parts.push(bell.due.today + " heute fällig");
    }
    return "Heute und Posteingang: " + parts.join(", ");
  }
  function renderButton() {
    if (!button) return;
    const b = badgeState(bell);
    countEl.textContent = b.text;
    countEl.classList.toggle("hidden", !b.text);
    countEl.classList.toggle("is-due", b.due);
    dotEl.classList.toggle("hidden", !b.dot);
    button.classList.toggle("has-overdue", b.overdue);
    button.setAttribute("aria-label", describe());
    button.title = describe() + " (" + SHORTCUT.label + ")";
  }
  function readCached() {
    try {
      const c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
      if (c && typeof c.t === "number" && Date.now() - c.t >= 0 && Date.now() - c.t < MIN_GAP_MS && c.data) return c;
    } catch (err) { /* sessionStorage gesperrt: dann eben ohne */ }
    return null;
  }
  function writeCached(data) {
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), data })); } catch (err) { /* ignorieren */ }
  }
  let lastFetchAt = 0;
  async function refreshCount(force) {
    if (force !== true) {
      if (Date.now() - lastFetchAt < MIN_GAP_MS) return;
      const cached = readCached();
      if (cached) {
        lastFetchAt = cached.t;
        applyCount(cached.data);
        return;
      }
    }
    lastFetchAt = Date.now();
    try {
      const data = await api("/api/console/bell");
      writeCached(data);
      applyCount(data);
    } catch (err) {
      // Zähler bleibt stehen; die Glocke ist Rahmen, nicht Inhalt. Antwortet die Console gar
      // nicht (404 = Route fehlt, 401/403/503 = nicht eingerichtet), wird nicht weiter gefragt —
      // sonst stünde jede Minute ein Fehler in der Browserkonsole. 429 (Bremse): der nächste Takt
      // versucht es wieder.
      if (err && [401, 403, 404, 503].includes(err.status)) stopPolling();
    }
  }
  function applyCount(data) {
    const unread = Number(data.unread) || 0;
    bell = { unread, due: dueFromBell(data.due) };
    if (lastUnread !== null && unread > lastUnread) {
      announce(unread - lastUnread === 1 ? "Neue Meldung im Posteingang." : unread - lastUnread + " neue Meldungen im Posteingang.");
    }
    lastUnread = unread;
    renderButton();
  }
  function stopPolling() {
    pollingOff = true;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }
  function announce(text) {
    const target = isOpen() && panelLive ? panelLive : live;
    if (target) target.textContent = text;
  }
  function startPolling() {
    if (pollTimer || pollingOff) return;
    pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") refreshCount();
    }, POLL_MS);
  }

  function build(slot) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "icon-btn shell-bell";
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", "shell-bell-panel");
    button.setAttribute("aria-keyshortcuts", SHORTCUT.aria);
    button.innerHTML = BELL_ICON;
    countEl = node("span", "shell-bell-count hidden");
    countEl.setAttribute("aria-hidden", "true");
    button.appendChild(countEl);
    dotEl = node("span", "shell-bell-dot hidden");
    dotEl.setAttribute("aria-hidden", "true");
    button.appendChild(dotEl);
    button.addEventListener("click", () => (isOpen() ? close() : open()));
    slot.appendChild(button);
    live = node("span", "sr-only");
    live.setAttribute("role", "status");
    live.setAttribute("aria-live", "polite");
    slot.appendChild(live);
    renderButton();
  }

  // --- Panel ----------------------------------------------------------------
  function isOpen() {
    return !!(panel && !panel.classList.contains("hidden"));
  }
  function ensurePanel() {
    if (panel) return;
    backdrop = node("div", "shell-bell-backdrop hidden");
    backdrop.addEventListener("click", close);
    panel = node("div", "shell-bell-panel hidden");
    panel.id = "shell-bell-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby", "shell-bell-title");
    panelLive = node("span", "sr-only");
    panelLive.setAttribute("role", "status");
    panelLive.setAttribute("aria-live", "polite");
    panelBody = node("div", "shell-bell-frame");
    panel.appendChild(panelLive);
    panel.appendChild(panelBody);
    document.body.appendChild(backdrop);
    document.body.appendChild(panel);
  }
  async function open() {
    ensurePanel();
    backdrop.classList.remove("hidden");
    panel.classList.remove("hidden");
    button.setAttribute("aria-expanded", "true");
    render();
    const d = window.stackDialog;
    if (d && typeof d.trap === "function") d.trap(panel, { onClose: close, returnFocusTo: button });
    focusActiveTab();
    const now = Date.now();
    if (now - todayLoadedAt > PANEL_FRESH_MS) loadToday();
    if (now - inboxLoadedAt > PANEL_FRESH_MS) loadInbox();
  }
  function close() {
    if (!isOpen()) return;
    panel.classList.add("hidden");
    backdrop.classList.add("hidden");
    button.setAttribute("aria-expanded", "false");
    if (window.stackDialog && typeof window.stackDialog.release === "function") window.stackDialog.release();
    else button.focus();
  }
  function focusActiveTab() {
    const t = panel && panel.querySelector('[role="tab"][aria-selected="true"]');
    if (t) t.focus();
  }

  async function loadToday() {
    todayState = todayData ? "ready" : "loading";
    if (!todayData) render();
    try {
      todayData = await api("/api/console/today");
      todayState = "ready";
      todayLoadedAt = Date.now();
      if (todayData && todayData.counts) {
        const sev = severeDue(todayData.items);
        bell.due = { overdue: sev.overdue, today: sev.today, soon: todayData.counts.soon, degraded: (todayData.degraded || []).length };
        renderButton();
      }
    } catch (err) {
      todayState = todayData ? "ready" : "error";
    }
    if (isOpen()) render();
  }
  async function loadInbox(more) {
    if (!more) inboxState = inboxData.items.length ? "ready" : "loading";
    if (!more && !inboxData.items.length) render();
    try {
      const before = more && inboxData.items.length ? "&before=" + inboxData.items[inboxData.items.length - 1].id : "";
      const data = await api("/api/console/inbox?limit=30" + before);
      const items = Array.isArray(data.items) ? data.items : [];
      inboxData = { items: more ? inboxData.items.concat(items) : items, hasMore: !!data.hasMore, unread: Number(data.unread) || 0 };
      bell.unread = inboxData.unread;
      lastUnread = bell.unread;
      inboxState = "ready";
      if (!more) inboxLoadedAt = Date.now();
      renderButton();
    } catch (err) {
      inboxState = inboxData.items.length ? "ready" : "error";
    }
    if (isOpen()) render();
  }

  // Beim Neuzeichnen geht der Fokus verloren, wenn das fokussierte Element
  // ersetzt wird. Er wird über eine stabile Kennung wiedergefunden.
  function keepFocus(fn) {
    const active = document.activeElement;
    const key = active && panel.contains(active) ? active.getAttribute("data-focus-key") : null;
    fn();
    if (key) {
      const again = panel.querySelector('[data-focus-key="' + CSS.escape(key) + '"]');
      if (again) again.focus();
      else focusActiveTab();
    }
  }

  function render() {
    if (!panel) return;
    keepFocus(() => {
      parkedOpen = new Set(Array.from(panel.querySelectorAll("details.shell-bell-parked[open]")).map((d) => d.dataset.kind));
      panelBody.textContent = "";
      const head = node("div", "shell-bell-head");
      const title = node("h2", "", "Heute und Posteingang");
      title.id = "shell-bell-title";
      head.appendChild(title);
      const closeBtn = node("button", "icon-btn shell-bell-close");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "Schließen");
      closeBtn.setAttribute("data-focus-key", "close");
      closeBtn.innerHTML = CLOSE_ICON;
      closeBtn.addEventListener("click", close);
      head.appendChild(closeBtn);
      panelBody.appendChild(head);

      const tabs = node("div", "tabs shell-bell-tabs");
      tabs.setAttribute("role", "tablist");
      tabs.setAttribute("aria-label", "Ansicht");
      const todayCount = todayData && todayData.counts ? todayData.counts.total : null;
      tabs.appendChild(tabButton("today", "Heute", todayCount));
      tabs.appendChild(tabButton("inbox", "Posteingang", inboxData.unread || bell.unread || 0, "ungelesen"));
      panelBody.appendChild(tabs);
      wireTabs(tabs);

      const body = node("div", "shell-bell-body");
      body.id = "shell-bell-tabpanel";
      body.setAttribute("role", "tabpanel");
      body.setAttribute("aria-labelledby", "shell-bell-tab-" + tab);
      panelBody.appendChild(body);
      if (tab === "today") renderToday(body);
      else renderInbox(body);

      const foot = node("div", "shell-bell-foot");
      const url = safeUrl(settingsUrl());
      if (url) {
        const a = node("a", "", "Benachrichtigungen einstellen");
        a.href = url;
        foot.appendChild(a);
      }
      foot.appendChild(node("span", "muted", SHORTCUT.label + " öffnet und schließt"));
      panelBody.appendChild(foot);
    });
  }

  // Reiter-Tastatur wie shared/tablist.js (Pfeile, Pos1/Ende, wanderndes
  // tabindex) — hier selbst, weil tablist.js nicht auf jeder Seite geladen ist.
  function wireTabs(list) {
    const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
    const activate = (t) => {
      tab = t.dataset.tab;
      render();
      const again = document.getElementById(t.id);
      if (again) again.focus();
    };
    tabs.forEach((t, i) => {
      t.tabIndex = t.getAttribute("aria-selected") === "true" ? 0 : -1;
      t.addEventListener("click", () => activate(t));
      t.addEventListener("keydown", (ev) => {
        let target = null;
        if (ev.key === "ArrowRight" || ev.key === "ArrowDown") target = tabs[(i + 1) % tabs.length];
        else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") target = tabs[(i - 1 + tabs.length) % tabs.length];
        else if (ev.key === "Home") target = tabs[0];
        else if (ev.key === "End") target = tabs[tabs.length - 1];
        if (target) {
          ev.preventDefault();
          activate(target);
        }
      });
    });
  }

  function tabButton(key, label, count, countWord) {
    const b = node("button", "tab-btn");
    b.type = "button";
    b.id = "shell-bell-tab-" + key;
    b.dataset.tab = key;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(tab === key));
    b.setAttribute("aria-controls", "shell-bell-tabpanel");
    b.setAttribute("data-focus-key", "tab-" + key);
    b.appendChild(node("span", "", label));
    if (count != null && count > 0) {
      const c = node("span", "shell-bell-tabcount", String(count));
      b.appendChild(c);
      if (countWord) b.setAttribute("aria-label", label + ", " + count + " " + countWord);
    }
    return b;
  }

  function emptyState(body, heading, text) {
    const e = node("div", "empty-state shell-bell-empty");
    e.appendChild(node("h3", "", heading));
    e.appendChild(node("p", "", text));
    body.appendChild(e);
  }
  function loading(body) {
    const wrap = node("div", "shell-bell-loading");
    wrap.appendChild(node("span", "sr-only", "Lädt …"));
    for (let i = 0; i < 3; i++) wrap.appendChild(node("div", "skeleton-block"));
    body.appendChild(wrap);
  }

  // --- Reiter „Heute" ---------------------------------------------------------
  function filtered(items) {
    const c = window.stackShell && window.stackShell.customer;
    return items.filter((i) => {
      if (filter === "mine") return i.mine;
      if (filter === "customer") return c && i.customer && i.customer.id === c.id;
      return true;
    });
  }

  function renderToday(body) {
    if (todayState === "loading" || todayState === "idle") return loading(body);
    if (todayState === "error" || !todayData || !Array.isArray(todayData.items)) {
      return emptyState(body, "Heute ist gerade nicht verfügbar", "Bitte in einer Minute erneut öffnen. Deine Apps bleiben erreichbar.");
    }
    const now = Date.now();
    const all = todayData.items;
    const open = all.filter((i) => i.state === "open");

    // Filter: alle / meine / aktueller Kunde. Pillen mit aria-pressed (Filter,
    // kein Reiter — sie engen die Liste ein).
    const chips = node("div", "chips shell-bell-filters");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", "Filter");
    const customer = window.stackShell && window.stackShell.customer;
    const options = [["all", "Alle", open.length], ["mine", "Meine", open.filter((i) => i.mine).length]];
    if (customer && customer.id) options.push(["customer", customer.name || "Aktueller Kunde", open.filter((i) => i.customer && i.customer.id === customer.id).length]);
    if (filter === "customer" && !(customer && customer.id)) filter = "all";
    options.forEach(([key, label, n]) => {
      const b = node("button", "chip");
      b.type = "button";
      b.setAttribute("aria-pressed", String(filter === key));
      b.setAttribute("data-focus-key", "filter-" + key);
      b.appendChild(node("span", "", label));
      b.appendChild(node("span", "chip-count", String(n)));
      b.addEventListener("click", () => {
        filter = key;
        render();
      });
      chips.appendChild(b);
    });
    body.appendChild(chips);

    const degraded = Array.isArray(todayData.degraded) ? todayData.degraded : [];
    if (degraded.length) {
      const note = node("p", "shell-bell-degraded", "! " + degraded.length + (degraded.length === 1 ? " Quelle" : " Quellen") + " nicht erreichbar: " + degraded.map((d) => moduleName(d.module)).join(", ") + ". Die Liste ist unvollständig.");
      body.appendChild(note);
    }

    const visible = filtered(open);
    if (!visible.length) {
      emptyState(body, filter === "all" ? "Nichts fällig" : "Nichts Passendes fällig",
        filter === "all" ? "Für heute und die nächsten 48 Stunden steht nichts an." : "Wähle „Alle“, um auch die übrigen Einträge zu sehen.");
    }
    // Nach Schwere gruppieren, nicht mehr nach Fälligkeit (Design-Runde 2) — je Gruppe höchstens
    // GROUP_LIMIT Zeilen, Rest hinter „Alle anzeigen"; die Fälligkeit steht weiter in jeder Zeile.
    SEVERITY_GROUPS.forEach((key) => {
      const list = visible.filter((i) => (SEVERITY[i.severity] ? i.severity : "info") === key);
      if (!list.length) return;
      const expanded = expandedGroups.has(key);
      const shown = expanded ? list : list.slice(0, GROUP_LIMIT);
      const section = node("section", "shell-bell-group");
      const h = node("h3", "shell-bell-grouphead");
      h.appendChild(severityBadge(key));
      h.appendChild(node("span", "shell-bell-groupcount", String(list.length)));
      section.appendChild(h);
      const ul = node("ul", "shell-bell-list");
      shown.forEach((item) => ul.appendChild(todayRow(item, now)));
      section.appendChild(ul);
      if (list.length > GROUP_LIMIT && !expanded) {
        const more = node("button", "btn btn-ghost btn-sm shell-bell-more", "Alle anzeigen (" + list.length + ")");
        more.type = "button";
        more.setAttribute("data-focus-key", "more-" + key);
        more.addEventListener("click", () => {
          // Der Knopf verschwindet nach dem Neuzeichnen (keepFocus() in render() findet ihn dann
          // nicht mehr und springt auf den Reiter zurück) — der Fokus soll stattdessen auf die
          // erste neu sichtbare Zeile, dieselbe Stelle wie nach Quittieren/Zurückstellen.
          const firstNew = list[GROUP_LIMIT] ? list[GROUP_LIMIT].id : null;
          expandedGroups.add(key);
          render();
          focusAfterChange(firstNew);
        });
        section.appendChild(more);
      }
      body.appendChild(section);
    });

    // Quittierte und zurückgestellte stehen eingeklappt darunter — beides
    // lässt sich zurücknehmen, und nichts verschwindet spurlos.
    const acked = filtered(all.filter((i) => i.state === "acked"));
    const snoozed = filtered(all.filter((i) => i.state === "snoozed"));
    if (snoozed.length) body.appendChild(parkedBlock("Zurückgestellt", snoozed, now, "snoozed"));
    if (acked.length) body.appendChild(parkedBlock("Quittiert", acked, now, "acked"));
  }

  function severityBadge(sev) {
    const s = SEVERITY[sev] || SEVERITY.info;
    const b = node("span", "badge " + s.cls, s.glyph + " " + s.word);
    return b;
  }

  function todayRow(item, now) {
    const li = node("li", "shell-bell-item is-" + (SEVERITY[item.severity] ? item.severity : "info"));
    li.dataset.itemId = item.id;
    const meta = node("div", "cluster shell-bell-meta");
    meta.appendChild(severityBadge(item.severity));
    if (item.kind && KIND_WORDS[item.kind]) meta.appendChild(node("span", "badge", KIND_WORDS[item.kind]));
    meta.appendChild(node("span", "shell-bell-due" + (item.bucket === "overdue" ? " is-overdue" : ""), dueText(item.due, now)));
    li.appendChild(meta);

    const title = node("p", "shell-bell-title", item.problem || "");
    li.appendChild(title);
    const sub = [];
    if (item.object && item.object.label) sub.push(item.object.label);
    if (item.customer && item.customer.name) sub.push(item.customer.name);
    sub.push(moduleName(item.module));
    if (item.mine) sub.push("dir zugewiesen");
    else if (item.ownerName || item.owner) sub.push("zuständig: " + (item.ownerName || item.owner));
    li.appendChild(node("p", "shell-bell-sub", sub.join(" · ")));

    const actions = node("div", "cluster shell-bell-actions");
    const openUrl = safeUrl(item.action && item.action.url) || safeUrl(item.object && item.object.url);
    if (openUrl) {
      const a = node("a", "btn btn-secondary btn-sm", (item.action && item.action.label) || "Öffnen");
      a.href = openUrl;
      a.setAttribute("data-focus-key", "open-" + item.id);
      actions.appendChild(a);
    }
    (Array.isArray(item.actions) ? item.actions : []).forEach((act, i) => {
      const url = safeUrl(act.url);
      if (!url) return;
      const a = node("a", "btn btn-ghost btn-sm", act.label);
      a.href = url;
      a.setAttribute("data-focus-key", "act-" + i + "-" + item.id);
      actions.appendChild(a);
    });
    const ack = node("button", "btn btn-ghost btn-sm", "Quittieren");
    ack.type = "button";
    ack.setAttribute("data-focus-key", "ack-" + item.id);
    ack.setAttribute("aria-label", "Quittieren: " + (item.problem || ""));
    ack.addEventListener("click", () => changeState(item, { action: "ack", sig: item.sig }, "Quittiert. Der Eintrag kommt wieder, wenn er sich verschärft."));
    actions.appendChild(ack);
    actions.appendChild(snoozeControl(item));
    li.appendChild(actions);
    return li;
  }

  // „Zurückstellen" klappt drei Knöpfe auf, statt ein Menü mit Menürollen zu
  // spielen: es sind drei gewöhnliche Knöpfe, aria-expanded beschreibt genau das.
  function snoozeControl(item) {
    const wrap = node("div", "shell-bell-snooze");
    const toggle = node("button", "btn btn-ghost btn-sm", "Zurückstellen");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("data-focus-key", "snooze-" + item.id);
    const choices = node("div", "cluster shell-bell-snooze-choices hidden");
    choices.setAttribute("role", "group");
    choices.setAttribute("aria-label", "Zurückstellen bis");
    SNOOZE.forEach((s) => {
      const b = node("button", "btn btn-ghost btn-sm", s.label);
      b.type = "button";
      b.setAttribute("data-focus-key", "snooze-" + s.key + "-" + item.id);
      b.addEventListener("click", () => changeState(item, { action: "snooze", until: s.key }, "Zurückgestellt: " + s.label + "."));
      choices.appendChild(b);
    });
    toggle.addEventListener("click", () => {
      const openNow = choices.classList.contains("hidden");
      choices.classList.toggle("hidden", !openNow);
      toggle.setAttribute("aria-expanded", String(openNow));
      if (openNow) {
        const first = choices.querySelector("button");
        if (first) first.focus();
      }
    });
    wrap.appendChild(toggle);
    wrap.appendChild(choices);
    return wrap;
  }

  function parkedBlock(label, list, now, kind) {
    const details = node("details", "shell-bell-parked");
    details.dataset.kind = kind;
    if (parkedOpen.has(kind)) details.open = true;
    const summary = node("summary", "", label + " (" + list.length + ")");
    summary.setAttribute("data-focus-key", "parked-" + kind);
    details.appendChild(summary);
    const ul = node("ul", "shell-bell-list");
    list.forEach((item) => {
      const li = node("li", "shell-bell-item is-parked");
      const meta = node("div", "cluster shell-bell-meta");
      meta.appendChild(severityBadge(item.severity));
      meta.appendChild(node("span", "shell-bell-due", kind === "snoozed" ? "Zurückgestellt " + untilText(item.snoozedUntil) : dueText(item.due, now)));
      li.appendChild(meta);
      li.appendChild(node("p", "shell-bell-title", item.problem || ""));
      const actions = node("div", "cluster shell-bell-actions");
      const back = node("button", "btn btn-ghost btn-sm", kind === "snoozed" ? "Zurückstellen aufheben" : "Quittung zurücknehmen");
      back.type = "button";
      back.setAttribute("data-focus-key", "back-" + item.id);
      back.addEventListener("click", () => changeState(item, { action: kind === "snoozed" ? "unsnooze" : "unack" }, kind === "snoozed" ? "Zurückstellen aufgehoben." : "Quittung zurückgenommen."));
      actions.appendChild(back);
      li.appendChild(actions);
      ul.appendChild(li);
    });
    details.appendChild(ul);
    return details;
  }

  async function changeState(item, change, message) {
    // Der Eintrag, der nach dem Quittieren/Zurückstellen den Fokus bekommt: der nächste in der
    // Liste, sonst der vorige (Tastatur-Bedienung: Quittieren, Quittieren, Quittieren …).
    const order = Array.from(panel.querySelectorAll("li[data-item-id]")).map((li) => li.dataset.itemId);
    const at = order.indexOf(item.id);
    const nextId = at >= 0 ? order[at + 1] || order[at - 1] || null : null;
    try {
      const r = await api("/api/console/attention/state", { method: "POST", body: Object.assign({ id: item.id }, change) });
      // Zurückgestellt geht vor; sonst entscheidet die eben ausgeführte Aktion. (Ob eine ältere
      // Quittung nach „Zurückholen" noch passt, weiß erst der Server — die nächste Abfrage.)
      item.state = r.snoozedUntil ? "snoozed" : change.action === "ack" ? "acked" : "open";
      item.snoozedUntil = r.snoozedUntil ? new Date(r.snoozedUntil).toISOString() : null;
      recount();
      render();
      announce(message);
      focusAfterChange(nextId);
    } catch (err) {
      const d = window.stackDialog;
      if (d && typeof d.error === "function") d.error("Das hat nicht geklappt. Bitte erneut versuchen.");
    }
  }
  // Nach Quittieren/Zurückstellen ist die Zeile weg — der Fokus geht auf den
  // nächsten Eintrag (dessen „Quittieren"), sonst auf den ersten, sonst den Reiter.
  function focusAfterChange(nextId) {
    if (!panel) return;
    if (nextId) {
      const li = panel.querySelector('li[data-item-id="' + CSS.escape(nextId) + '"]');
      const target = li && (li.querySelector('[data-focus-key^="ack-"]') || li.querySelector("a, button"));
      if (target) {
        target.focus();
        return;
      }
    }
    if (panel.contains(document.activeElement)) return;
    const next = panel.querySelector(".shell-bell-actions button, .shell-bell-actions a");
    if (next) next.focus();
    else focusActiveTab();
  }
  function recount() {
    if (!todayData) return;
    const c = { overdue: 0, today: 0, soon: 0, total: 0, mine: 0, acked: 0, snoozed: 0 };
    todayData.items.forEach((i) => {
      if (i.state === "snoozed") c.snoozed++;
      else if (i.state === "acked") c.acked++;
      else {
        c[i.bucket]++;
        c.total++;
        if (i.mine) c.mine++;
      }
    });
    todayData.counts = c;
    const sev = severeDue(todayData.items);
    bell.due = { overdue: sev.overdue, today: sev.today, soon: c.soon, degraded: (todayData.degraded || []).length };
    renderButton();
  }

  // --- Reiter „Posteingang" -----------------------------------------------------
  function renderInbox(body) {
    if (inboxState === "loading" || inboxState === "idle") return loading(body);
    if (inboxState === "error") return emptyState(body, "Posteingang gerade nicht verfügbar", "Bitte in einer Minute erneut öffnen.");
    const bar = node("div", "shell-bell-inboxbar");
    bar.appendChild(node("span", "muted", inboxData.unread === 1 ? "1 ungelesen" : inboxData.unread + " ungelesen"));
    if (inboxData.unread > 0) {
      const all = node("button", "btn btn-ghost btn-sm", "Alle als gelesen markieren");
      all.type = "button";
      all.setAttribute("data-focus-key", "read-all");
      all.addEventListener("click", () => markRead({ all: true }));
      bar.appendChild(all);
    }
    body.appendChild(bar);
    if (!inboxData.items.length) {
      const url = safeUrl(settingsUrl());
      emptyState(body, "Keine Meldungen", "Hier landet, was dich persönlich betrifft — zum Beispiel ein Ticket, das dir zugewiesen wird." + (url ? " Welche Ereignisse das sind, stellst du unten ein." : ""));
      return;
    }
    const now = Date.now();
    const ul = node("ul", "shell-bell-list");
    inboxData.items.forEach((m) => {
      const li = node("li", "shell-bell-item shell-bell-msg" + (m.read ? "" : " is-unread"));
      const meta = node("div", "cluster shell-bell-meta");
      if (!m.read) meta.appendChild(node("span", "badge badge-info", "● Neu"));
      meta.appendChild(node("span", "shell-bell-app", moduleName(m.app) + (m.label ? " · " + m.label : "")));
      meta.appendChild(node("span", "shell-bell-due", ageText(m.createdAt, now)));
      li.appendChild(meta);
      const url = safeUrl(m.url);
      const title = node("p", "shell-bell-title");
      if (url) {
        const a = node("a", "", m.title);
        a.href = url;
        a.setAttribute("data-focus-key", "msg-" + m.id);
        // Erst als gelesen markieren, dann folgen — kein Warten auf die Antwort.
        a.addEventListener("click", () => {
          if (!m.read) markRead({ ids: [m.id] }, true);
        });
        title.appendChild(a);
      } else {
        title.textContent = m.title;
      }
      li.appendChild(title);
      if (m.text) li.appendChild(node("p", "shell-bell-sub", m.text));
      if (!m.read) {
        const actions = node("div", "cluster shell-bell-actions");
        const r = node("button", "btn btn-ghost btn-sm", "Als gelesen markieren");
        r.type = "button";
        r.setAttribute("data-focus-key", "read-" + m.id);
        r.setAttribute("aria-label", "Als gelesen markieren: " + m.title);
        r.addEventListener("click", () => markRead({ ids: [m.id] }));
        actions.appendChild(r);
        li.appendChild(actions);
      }
      ul.appendChild(li);
    });
    body.appendChild(ul);
    if (inboxData.hasMore) {
      const more = node("button", "btn btn-ghost btn-sm shell-bell-more", "Ältere laden");
      more.type = "button";
      more.setAttribute("data-focus-key", "more");
      more.addEventListener("click", () => loadInbox(true));
      body.appendChild(more);
    }
  }

  async function markRead(change, silent) {
    try {
      const r = await api("/api/console/inbox/read", { method: "POST", body: change, keepalive: !!silent });
      inboxData.items.forEach((m) => {
        if (change.all || (change.ids && change.ids.indexOf(m.id) >= 0)) m.read = true;
      });
      inboxData.unread = Number(r.unread) || 0;
      bell.unread = inboxData.unread;
      lastUnread = bell.unread;
      try { sessionStorage.removeItem(CACHE_KEY); } catch (err) { /* ignorieren */ }
      renderButton();
      if (!silent && isOpen()) {
        render();
        announce(change.all ? "Alle Meldungen als gelesen markiert." : "Als gelesen markiert.");
        focusAfterChange();
      }
    } catch (err) {
      if (!silent && window.stackDialog && typeof window.stackDialog.error === "function") window.stackDialog.error("Das hat nicht geklappt. Bitte erneut versuchen.");
    }
  }

  // --- Start ------------------------------------------------------------------
  function start() {
    if (started) return;
    const slot = document.querySelector(".shell-bell-slot");
    if (!slot) return;
    started = true;
    build(slot);
    refreshCount();
    startPolling();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && !pollingOff) refreshCount();
    });
    document.addEventListener("stack:customer", () => {
      if (isOpen() && tab === "today") render();
    });
  }

  document.addEventListener("keydown", (ev) => {
    if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return;
    if (String(ev.key).toLowerCase() !== SHORTCUT.key && ev.code !== "KeyN") return;
    if (!button) return;
    // In Eingabefeldern gehört die Taste dem Feld (Sonderzeichen auf manchen Tastaturen).
    const t = ev.target;
    if (t && (t.isContentEditable || (t.matches && t.matches("input, textarea, select, [contenteditable]:not([contenteditable=false])")))) return;
    if (isOpen()) {
      ev.preventDefault();
      close();
      return;
    }
    // Liegt schon ein anderer Dialog offen (Palette, App-Dialog), bleibt die
    // Taste wirkungslos — wie Strg+K in app-shell.js.
    if (window.stackDialog && typeof window.stackDialog.isOpen === "function" && window.stackDialog.isOpen()) return;
    ev.preventDefault();
    open();
  });

  // Die Shell meldet, ob ihre API antwortet (app-shell.js, refreshNav).
  document.addEventListener("stack:shell-api", (ev) => {
    if (ev.detail && ev.detail.available) start();
  });
  if (window.stackShell && window.stackShell.apiAvailable) start();

  window.stackBell = { open: () => button && open(), close: close, refresh: () => refreshCount(true) };
})(typeof window !== "undefined" ? window : globalThis);
