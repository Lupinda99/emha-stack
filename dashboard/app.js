// Dashboard „Dein Arbeitsplatz" (Design-Runde 3, 2026-09-28; kompakter seit 2026-09-29): oben
// Kennzahlen, darunter zwei kleine Karten — „Meine Tickets" (nur die Zahlen mir zugewiesen / in
// meinen Gruppen) und „Offene Probleme" je Bereich (Kritisch/Warnung/Info) —, dann direkt der
// App-Katalog. Datenquellen sind NUR die Console-Routen (same-origin, CSP connect-src 'self'):
// /api/console/attention (ein Fan-out liefert „alles" und „meine Arbeit"), /api/console/my-tickets
// (die zwei Ticketzahlen), /api/console/deadlines (Kachel „Fristen ≤ 30 Tage", nur Zahlen) und
// /api/console/nav (Rechte, Favoriten). Jeder Block lädt und scheitert
// für sich — fällt die Attention Queue aus, bleibt der Katalog bedienbar.
(function () {
  "use strict";
  // Altlast der früheren Startseite (Zuletzt-Liste im Browser): einmal aufräumen. „Zuletzt geöffnet"
  // steht seit 2026-09-29 nur noch in der Befehlspalette. try/catch: gesperrter Speicher (privates
  // Fenster) darf nichts stören.
  try { localStorage.removeItem("emha_dashboard_recent"); } catch { /* egal */ }
  const $ = (id) => document.getElementById(id);
  document.querySelectorAll("[data-loading]").forEach((el) => { el.textContent = stackText.LOADING; }); // Ladewort steht nur in dialog.js
  // Zeichen der Kacheln und Sterne aus dem gemeinsamen Satz (shared/icons.js), nicht als Kopie im Markup.
  document.querySelectorAll(".app-icon-box[data-icon]").forEach((box) => { box.innerHTML = stackIcon(box.dataset.icon, 20); });
  const cards = Array.from(document.querySelectorAll(".app-card[data-slug]")); // Katalog-Reihenfolge, fest
  const bySlug = new Map(cards.map((card) => [card.dataset.slug, card]));
  const filters = Array.from(document.querySelectorAll(".seg-btn[data-filter]"));
  // Filter „Werkzeuge“ = Menü „Werkzeuge“ der Kopfleiste: eine Quelle (stackShell.toolboxSlugs aus app-shell.js).
  // Das Markup trägt dieselbe Zuordnung schon statisch (Test scripts/test/w1s-dashboard.test.js).
  const toolbox = window.stackShell && typeof window.stackShell.toolboxSlugs === "function" ? new Set(window.stackShell.toolboxSlugs()) : null;
  if (toolbox) cards.forEach((card) => { if (toolbox.has(card.dataset.slug)) card.dataset.group = "tools"; });
  const titles = { all: "Alle Apps", kunden: "Kunden & Doku", service: "Service & Prozesse", infra: "Infrastruktur", tools: "Werkzeuge" };
  // „Offene Probleme“ ist ein stackDialog (Fokusfalle, Esc, Fokusrückgabe zentral). Das Markup liegt im verborgenen
  // Halter und wandert beim Öffnen in die Dialogkarte, beim Schließen zurück: alle ids bleiben erhalten.
  const layout = $("attention-dialog"), holder = $("attention-holder");
  let problemsDlg = null;
  const dialogOpen = () => !!problemsDlg;
  const PAGE_SIZE = 6;
  const SEVERITY = {
    critical: { word: "Kritisch", sign: "●" },
    warning: { word: "Warnung", sign: "!" },
    info: { word: "Hinweis", sign: "i" },
  };
  const rank = { critical: 0, warning: 1, info: 2 };
  // Stufe -> Klasse der Zustandsleiter (.st-crit/.st-warn); „Hinweis“ ist keine Stufe und behält .is-info.
  const SEV_CLASS = { critical: "st-crit", warning: "st-warn", info: "is-info" };
  // Wörter der Bereichsübersicht (Auftrag: „Kritisch / Warnung / Info"), Zeichen wie in der Zeile.
  const AREA_WORDS = { critical: ["Kritisch", "Kritisch"], warning: ["Warnung", "Warnungen"], info: ["Info", "Info"] };
  const AREA_NAMES = { customers: "Kunden" }; // Kundenstamm-Befunde (Abgleich) ohne eigene Katalogkarte
  let category = "all", favorites = [], navAvailable = false, saving = false;
  let username = "", allowedModules = null, navDone = false; // null = noch unbekannt, alles anbieten; navDone: Rechte-Antwort (auch Fehler) ist da
  let activeCustomer = window.stackShell?.customer || null;
  let attentionStarted = false; // der erste Abruf der Problemübersicht ist gelaufen (siehe firstAttention am Ende)
  const initialCustomerId = new URLSearchParams(location.search).get("customer");
  if (!activeCustomer && initialCustomerId) activeCustomer = { id: initialCustomerId };
  const queue = { items: [], mine: [], degraded: [], restricted: [], available: false, mineAvailable: false, mineOn: false, page: 0, severity: "all", preset: "all", area: "all", loaded: false };
  const myTickets = { loaded: false, available: false, assigned: 0, groups: 0, hasGroups: false, canCreate: false };
  let requestNumber = 0, currentRequest = null, dialogOpener = null, ticketsRequest = 0, deadlinesRequest = 0;
  // Fristen ≤ 30 Tage (Paket P17 fristen): Zahl über alle Kunden (oder den gewählten) aus doku, status,
  // tickets und emergency. Eigene Abfrage, weil die Zahl ein Kalender ist, keine Meldung der Queue.
  const deadlines = { loaded: false, available: false, due30: 0, overdue: 0, degraded: [] };

  const nameOf = (card) => card.querySelector(".name").textContent.trim();
  const allowed = (card) => card.dataset.allowed !== "false";
  const moduleAllowed = (slug) => !slug || !allowedModules || allowedModules.has(slug);
  // Rechte, die dem Nutzer fehlen und Einträge der Queue sperren (Antwort `restricted` der Console): eine Kachel
  // mit data-perm, die so ein Recht braucht, erscheint nicht — „0 · Nichts offen“ wäre für jemanden, der die
  // RMM-Meldungen gar nicht sehen darf, eine falsche Auskunft (Nachbesserung Welle G).
  const lacksRight = (key) => !!key && queue.restricted.includes(key);
  const appUrl = (slug) => window.stack?.url(slug) || "https://" + slug + "." + location.hostname;
  const customerUrl = (id) => appUrl("customers") + "/#/kunden/" + encodeURIComponent(id);
  const areaName = (slug) => (bySlug.has(slug) ? nameOf(bySlug.get(slug)) : AREA_NAMES[slug] || slug);
  // Ticketliste im Service Desk mit dem Umfang-Umschalter (?umfang=mir|gruppen); mit gewähltem
  // Kunden zählt die Karte nur dessen Tickets, also führt auch der Link auf dessen Liste.
  const ticketListUrl = (umfang) => appUrl("tickets") + "/#/tickets?umfang=" + umfang
    + (activeCustomer?.id ? "&customer=" + encodeURIComponent(activeCustomer.id) : "");

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function safeUrl(raw) {
    if (typeof raw !== "string" || !raw.trim()) return null;
    try { const url = new URL(raw, location.origin); return ["http:", "https:"].includes(url.protocol) ? url.href : null; }
    catch { return null; }
  }
  async function json(url, options = {}) {
    let response;
    try { response = await fetch(url, { ...options, headers: { Accept: "application/json", ...options.headers } }); }
    catch (err) { throw new Error(friendlyFetchError(err)); }
    if (!response.ok) throw friendlyFetchError.httpError(response, await response.json().catch(() => ({})));
    return response.json();
  }
  function announce(text) { $("live-status").textContent = text; }
  const severityOf = (item) => (item.severity === "error" ? "critical" : SEVERITY[item.severity] ? item.severity : "info");

  // --- Kennzahlen -------------------------------------------------------------------------------
  // Jede Kachel ist ein Ausschnitt derselben Queue und öffnet genau diesen Ausschnitt (#probleme=<key>),
  // damit Zahl und Liste immer übereinstimmen. Wo die Ziel-App denselben Filter per Adresse kennt,
  // führt „In der App öffnen" im Dialog weiter (presetAppLink).
  const isOffline = (i) => i.module === "doku" && i.object?.type === "Agent";
  const PRESETS = {
    mine: { label: "Meine Tickets", source: "mine", pick: (i) => i.module === "tickets" },
    sla: { label: "SLA gefährdet oder gerissen", pick: (i) => i.module === "tickets" && i.kind === "sla" },
    alarms: { label: "Offene Alarme", pick: (i) => i.kind === "alarm" && !isOffline(i) },
    runbooks: { label: "Runbooks fällig", pick: (i) => i.module === "runbooks" },
    offline: { label: "Geräte offline", pick: isOffline },
  };
  function presetItems(key) {
    const preset = PRESETS[key];
    if (!preset) return queue.items;
    return (preset.source === "mine" ? queue.mine : queue.items).filter(preset.pick);
  }
  function countBy(list) {
    const c = { critical: 0, warning: 0, info: 0 };
    list.forEach((i) => { c[severityOf(i)]++; });
    return c;
  }
  function kpiMeta(key, list, c) {
    if (!list.length) return key === "mine" ? "Nichts, das drängt" : "Nichts offen";
    if (key === "sla") return c.critical + " gerissen · " + c.warning + " gefährdet";
    if (key === "runbooks") {
      const now = Date.now();
      const overdue = list.filter((i) => i.dueAt && Date.parse(i.dueAt) < now).length;
      return overdue ? overdue + " überfällig" : "in den nächsten Tagen";
    }
    if (key === "offline") return "Agenten ohne Meldung";
    if (c.critical) return c.critical + " kritisch";
    return key === "mine" ? "mit Frist oder SLA" : c.warning + " Warnungen";
  }
  function renderKpis() {
    document.querySelectorAll("#kpi-grid > li[data-kpi]").forEach((li) => {
      const key = li.dataset.kpi;
      li.hidden = !moduleAllowed(li.dataset.module) || lacksRight(li.dataset.perm);
      if (!queue.loaded) return; // Ladezustand steht im Markup
      const tile = li.querySelector(".kpi");
      const value = tile.querySelector(".kpi-value"), meta = tile.querySelector(".kpi-meta");
      tile.classList.remove("st-crit", "st-warn", "st-ok", "st-none", "is-quiet");
      const unavailable = !queue.available || (PRESETS[key].source === "mine" && !queue.mineAvailable);
      if (unavailable) {
        value.textContent = "–";
        meta.textContent = "Nicht verfügbar";
        tile.classList.add("st-none");
        return;
      }
      const list = presetItems(key), c = countBy(list);
      value.textContent = list.length;
      meta.textContent = kpiMeta(key, list, c);
      // „ok ist leise“ (ID-03): Wert 0 bekommt weder Streifen noch Farbe (.is-quiet), Farbe nur bei Wert > 0.
      tile.classList.add(c.critical ? "st-crit" : list.length ? "st-warn" : "is-quiet");
    });
  }

  // --- Zeilen (zentrale .attention-row aus tokens.css) -------------------------------------------
  function formatAge(iso) {
    const time = iso ? new Date(iso).getTime() : NaN;
    if (!Number.isFinite(time)) return "Zeitpunkt unbekannt";
    const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
    if (minutes < 60) return "seit " + minutes + " Min.";
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return "seit " + hours + " Std.";
    return "seit " + Math.floor(hours / 24) + " Tagen";
  }
  function buildRow(item, { compact = false } = {}) {
    const sev = severityOf(item);
    const row = node("article", "attention-row " + SEV_CLASS[sev]);
    const badge = node("span", "attention-severity");
    const sign = node("span", "attention-sign", SEVERITY[sev].sign);
    sign.setAttribute("aria-hidden", "true");
    badge.append(sign, SEVERITY[sev].word);
    const main = node("div", "attention-main");
    const objectUrl = safeUrl(item.object?.url) || safeUrl(item.action?.url);
    const title = node(objectUrl ? "a" : "div", "attention-object", item.object?.label || item.problem || "Offene Meldung");
    if (objectUrl) title.href = objectUrl;
    main.append(title);
    if (item.problem && item.problem !== item.object?.label) main.append(node("p", "attention-problem", item.problem));
    const meta = node("p", "attention-meta");
    if (item.customer?.id) {
      const customer = node("a", "", item.customer.name || "Kunde öffnen");
      customer.href = customerUrl(item.customer.id);
      meta.append(customer);
    }
    if (item.since) meta.append(node("span", "", formatAge(item.since)));
    if (!compact) {
      meta.append(node("span", "", "Zuständig: " + (item.ownerName || item.owner || "nicht zugewiesen")));
      if (item.impact) meta.append(node("span", "", "Auswirkung: " + item.impact));
    }
    main.append(meta);
    row.append(badge, main);
    const actionUrl = !compact && safeUrl(item.action?.url);
    if (actionUrl) {
      const wrap = node("div", "attention-action");
      const action = node("a", "btn btn-ghost btn-sm", item.action.label || "Öffnen");
      action.href = actionUrl;
      wrap.append(action);
      row.append(wrap);
    }
    return row;
  }
  function note(className, text) { return node("p", className, text); }
  function skeletons(target, count) {
    for (let i = 0; i < count; i++) {
      const s = node("div", "skeleton-block");
      s.setAttribute("aria-hidden", "true");
      target.append(s);
    }
  }
  function failedBlock(target) {
    const box = node("div", "dash-empty");
    box.append(node("p", "", "Konnte nicht geladen werden. Deine Apps bleiben erreichbar."));
    const retry = node("button", "btn btn-ghost btn-sm", "Erneut laden");
    retry.type = "button";
    retry.addEventListener("click", loadAttention);
    box.append(retry);
    target.append(box);
  }
  const sortQueue = (list) => list.slice().sort((a, b) => (rank[severityOf(a)] - rank[severityOf(b)]) || new Date(a.since).getTime() - new Date(b.since).getTime());

  // Offene Probleme je Bereich: eine Zeile je App mit Befunden (.attention-row aus tokens.css —
  // die Farbmarke am Rand zeigt die schwerste Stufe), rechts die drei Zahlen, jede mit Zeichen und
  // Wort. Ein Klick auf den Bereich öffnet den Dialog auf genau diesen Bereich (#bereich=<slug>).
  function areaSummary(list) {
    const areas = new Map();
    list.forEach((item) => {
      const slug = item.module || "unbekannt";
      if (!areas.has(slug)) areas.set(slug, { slug, critical: 0, warning: 0, info: 0, total: 0 });
      const area = areas.get(slug);
      area[severityOf(item)]++;
      area.total++;
    });
    const order = (a) => (a.critical ? 0 : a.warning ? 1 : 2);
    return [...areas.values()].sort((a, b) => order(a) - order(b) || b.critical - a.critical || b.warning - a.warning || b.total - a.total || areaName(a.slug).localeCompare(areaName(b.slug), "de"));
  }
  function buildAreaRow(area) {
    const worst = area.critical ? "critical" : area.warning ? "warning" : "info";
    const row = node("li", "attention-row " + SEV_CLASS[worst]);
    const name = node("a", "dash-area-name", areaName(area.slug));
    name.href = "#bereich=" + encodeURIComponent(area.slug);
    const counts = node("span", "dash-area-counts");
    ["critical", "warning", "info"].forEach((sev) => {
      const n = area[sev];
      const count = node("span", "dash-sev " + SEV_CLASS[sev] + (n ? "" : " is-zero"));
      const sign = node("span", "", SEVERITY[sev].sign);
      sign.setAttribute("aria-hidden", "true");
      count.append(sign, " " + n + " " + AREA_WORDS[sev][n === 1 ? 0 : 1]);
      counts.append(count);
    });
    row.append(name, counts);
    return row;
  }
  // Hauptaktion des Arbeitsplatzes (RA-05): „Ticket anlegen“ nur, wenn die Person den Service Desk nutzen darf;
  // „Suchen oder Befehl“ öffnet die Palette der Kopfleiste (Strg+K) — Hinweis und Knopf in einem.
  function renderHeadActions() {
    // Erst zeigen, wenn der Service Desk das Recht „Tickets anlegen“ bestätigt hat: sonst blitzt der Knopf
    // kurz auf oder führt Lesende ins Leere.
    $("dash-new-ticket").hidden = !navDone || !moduleAllowed("tickets") || !myTickets.canCreate;
  }
  function renderMyTickets() {
    $("mine-panel").hidden = !moduleAllowed("tickets");
    [["mine-assigned", "assigned", "mir"], ["mine-groups", "groups", "gruppen"]].forEach(([id, key, umfang]) => {
      const tile = $(id), value = tile.querySelector(".kpi-value"), meta = tile.querySelector(".kpi-meta");
      tile.href = ticketListUrl(umfang);
      tile.classList.toggle("st-none", myTickets.loaded && !myTickets.available);
      tile.classList.toggle("is-quiet", myTickets.loaded && myTickets.available && !myTickets[key]);
      if (!myTickets.loaded) { value.textContent = "…"; meta.textContent = stackText.LOADING; return; }
      if (!myTickets.available) { value.textContent = "–"; meta.textContent = "Nicht verfügbar"; return; }
      value.textContent = myTickets[key];
      meta.textContent = key === "groups" && !myTickets.hasGroups ? "Keiner Gruppe zugeordnet"
        : "offen" + (activeCustomer ? " · " + (activeCustomer.name || "gewählter Kunde") : "");
    });
  }
  function renderDeadlines() {
    const tile = $("kpi-fristen");
    if (!tile) return;
    const value = tile.querySelector(".kpi-value"), meta = tile.querySelector(".kpi-meta");
    tile.classList.remove("st-crit", "st-warn", "st-ok", "st-none", "is-quiet");
    // Ziel der Kachel: mit gewähltem Kunden dessen Akte (Karte „Fristen"), sonst die Fristen-Ansicht in doku
    // (nur mit Zugriff darauf; ohne bleibt die Kachel eine reine Zahl).
    const to = activeCustomer?.id ? appUrl("customers") + "/#/kunden/" + encodeURIComponent(activeCustomer.id)
      : moduleAllowed("doku") ? appUrl("doku") + "/#/fristen?tage=30" : "";
    if (to) tile.href = to; else tile.removeAttribute("href");
    if (!deadlines.loaded) { value.textContent = "…"; meta.textContent = stackText.LOADING; return; }
    if (!deadlines.available) { value.textContent = "–"; meta.textContent = "Nicht verfügbar"; tile.classList.add("st-none"); return; }
    const partial = deadlines.degraded.length > 0;
    const names = deadlines.degraded.map((d) => d.label || d.module).join(", ");
    value.textContent = deadlines.due30;
    let text = !deadlines.due30 ? "Nichts in Sicht" : deadlines.overdue ? deadlines.overdue + " überfällig" : "in den nächsten 30 Tagen";
    if (partial) text += " · nicht vollständig (" + names + " nicht erreichbar)";
    meta.textContent = text;
    tile.classList.add(deadlines.overdue ? "st-crit" : deadlines.due30 ? "st-warn" : partial ? "st-none" : "is-quiet");
  }
  function renderPanels() {
    renderMyTickets();
    renderDeadlines();
    renderCalm();
    const areasList = $("areas-list");
    areasList.replaceChildren();
    if (!queue.loaded) skeletons(areasList, 2);
    else if (!queue.available) failedBlock(areasList);
    else if (!queue.items.length) areasList.append(note("dash-empty", queue.degraded.length ? "Keine Meldungen aus den erreichbaren Quellen." : "✓ Alles erledigt — keine offenen Meldungen."));
    else {
      const list = node("ul", "dash-areas");
      areaSummary(queue.items).forEach((area) => list.append(buildAreaRow(area)));
      areasList.append(list);
    }
    $("attention-total").textContent = queue.available ? "(" + queue.items.length + ")" : "";
    // Nur noch der Kundenkontext steht als Zeile über der Übersicht — die Zahlen stehen je Bereich.
    const summary = $("attention-summary");
    summary.hidden = queue.loaded && (!queue.available || !activeCustomer);
    summary.textContent = !queue.loaded ? "Lädt Übersicht …"
      : activeCustomer ? "Kunde: " + (activeCustomer.name || activeCustomer.id) : "";
    const degraded = $("worklist-degraded");
    degraded.replaceChildren();
    if (queue.available && queue.degraded.length) {
      const banner = node("div", "degraded-banner");
      const names = queue.degraded.map((d) => (bySlug.has(d.module) ? nameOf(bySlug.get(d.module)) : d.module)).filter(Boolean);
      banner.append(node("span", "", "! " + queue.degraded.length + (queue.degraded.length === 1 ? " Quelle" : " Quellen") + " nicht erreichbar (" + names.join(", ") + ") — die Zahlen sind unvollständig."));
      const retry = node("button", "btn btn-ghost btn-sm", "Erneut versuchen");
      retry.type = "button";
      retry.addEventListener("click", loadAttention);
      banner.append(retry);
      degraded.append(banner);
    }
  }
  // Alles ruhig: statt fünf bis sieben Nullkacheln eine Zeile (Audit 2026-11-13). Sobald irgendetwas nicht
  // null ist oder eine Quelle fehlt, kommen die Kacheln zurück — eine Null aus Unwissen wäre falsch beruhigend.
  function renderCalm() {
    const grid = $("kpi-grid"), calm = $("kpi-calm");
    const shown = [...grid.querySelectorAll(":scope > li[data-kpi]")].filter((li) => !li.hidden);
    const queueQuiet = queue.loaded && queue.available && queue.degraded.length === 0 && shown.every((li) => presetItems(li.dataset.kpi).length === 0);
    const deadlinesQuiet = deadlines.loaded && deadlines.available && deadlines.degraded.length === 0 && !deadlines.due30 && !deadlines.overdue;
    const quiet = queueQuiet && deadlinesQuiet;
    const words = { sla: "keine SLA-Gefahr", alarms: "keine offenen Alarme", runbooks: "keine Runbooks fällig", offline: "keine Geräte offline" };
    grid.hidden = quiet;
    calm.hidden = !quiet;
    if (quiet) calm.textContent = "✓ Alles ruhig: " + shown.map((li) => words[li.dataset.kpi]).concat("keine Fristen in 30 Tagen").join(", ") + ".";
    // Meine Tickets: zwei Nullen sind ebenfalls eine Zeile.
    const mineQuiet = myTickets.loaded && myTickets.available && !myTickets.assigned && !myTickets.groups;
    $("mine-grid").hidden = mineQuiet;
    $("mine-calm").hidden = !mineQuiet;
    if (mineQuiet) $("mine-calm").textContent = "✓ Nichts, das drängt: Dir ist nichts zugewiesen" + (myTickets.hasGroups ? ", und in deinen Gruppen ist nichts offen." : ".");
  }
  function renderWorklist() { renderKpis(); renderPanels(); renderHeadActions(); }

  // --- Dialog „Offene Probleme" ------------------------------------------------------------------
  function selectedItems() {
    let list = queue.mineOn ? queue.mine : queue.items;
    const preset = PRESETS[queue.preset];
    if (preset) list = (preset.source === "mine" ? queue.mine : list).filter(preset.pick);
    return sortQueue(list.filter((item) => (queue.severity === "all" || severityOf(item) === queue.severity)
      && (queue.area === "all" || item.module === queue.area)));
  }
  function presetAppLink() {
    if (queue.preset === "mine" && username && moduleAllowed("tickets")) {
      return { href: appUrl("tickets") + "/#/tickets?assignee=" + encodeURIComponent(username), label: "Alle meine Tickets im Service Desk" };
    }
    if (queue.preset === "sla" && moduleAllowed("tickets")) {
      return { href: appUrl("tickets") + "/#/tickets?sla=gefaehrdet", label: "SLA-gefährdete Tickets im Service Desk" };
    }
    if (queue.preset === "runbooks" && moduleAllowed("runbooks")) {
      return { href: appUrl("runbooks") + "/#/runs?overdue=true", label: "Überfällige Durchläufe in Runbooks" };
    }
    return null;
  }
  function renderProblems() {
    const body = $("attention-body"), mine = $("mine-toggle");
    body.replaceChildren();
    mine.classList.toggle("hidden", !queue.available);
    mine.disabled = !queue.mineAvailable;
    mine.textContent = queue.mineAvailable ? "Meine Arbeit (" + queue.mine.length + ")" : "Meine Arbeit nicht verfügbar";
    mine.setAttribute("aria-pressed", String(queue.mineOn));
    $("severity-filter").value = queue.severity;
    // Bereiche aus der Queue (plus der gewählte, falls er gerade leer ist), Reihenfolge nach Name.
    const areaSelect = $("area-filter");
    const slugs = new Set(queue.items.map((i) => i.module).filter(Boolean));
    if (queue.area !== "all") slugs.add(queue.area);
    areaSelect.replaceChildren(new Option("Alle Bereiche", "all"),
      ...[...slugs].sort((a, b) => areaName(a).localeCompare(areaName(b), "de")).map((slug) => new Option(areaName(slug), slug)));
    areaSelect.value = queue.area;
    $("preset-filter").value = queue.preset;
    const link = presetAppLink(), linkEl = $("preset-app-link");
    linkEl.classList.toggle("hidden", !link);
    if (link) { linkEl.href = link.href; linkEl.textContent = link.label; }
    $("problems-title").textContent = PRESETS[queue.preset] ? PRESETS[queue.preset].label
      : queue.area !== "all" ? "Offene Probleme: " + areaName(queue.area) : "Offene Probleme";
    $("attention-context").classList.toggle("hidden", !activeCustomer);
    $("attention-context-text").textContent = activeCustomer ? "Kunde: " + (activeCustomer.name || activeCustomer.id) : "";
    const degraded = $("attention-degraded");
    degraded.replaceChildren();
    if (queue.degraded.length) {
      const names = queue.degraded.map((d) => (bySlug.has(d.module) ? nameOf(bySlug.get(d.module)) : d.module)).filter(Boolean);
      const details = node("details", "degraded-note");
      details.append(node("summary", "", queue.degraded.length + " Quellen nicht erreichbar. Ergebnisse sind unvollständig."));
      details.append(node("p", "", names.join(", ")));
      degraded.append(details);
    }
    const all = selectedItems(), pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    queue.page = Math.min(queue.page, pages - 1);
    if (!queue.loaded) skeletons(body, 3);
    else if (!queue.available) body.append(emptyState("Probleme konnten nicht geladen werden", "Bitte erneut aktualisieren. Deine Apps bleiben erreichbar."));
    else if (!all.length) {
      const filtered = queue.mineOn || queue.severity !== "all" || queue.preset !== "all" || queue.area !== "all";
      body.append(emptyState(filtered ? "Keine passenden Probleme" : queue.degraded.length ? "Keine Meldungen aus den erreichbaren Quellen" : "Alles erledigt.",
        filtered ? "Ändere Bereich, Dringlichkeit oder Art, oder deaktiviere „Meine Arbeit“." : queue.degraded.length ? "Die Übersicht ist unvollständig. Aktualisiere sie später erneut." : "Aktuell liegen keine offenen Meldungen vor."));
    } else {
      const list = node("div", "problems-list");
      all.slice(queue.page * PAGE_SIZE, (queue.page + 1) * PAGE_SIZE).forEach((item) => list.append(buildRow(item)));
      body.append(list);
    }
    $("attention-page-status").textContent = !queue.loaded ? stackText.LOADING : !queue.available ? "Nicht verfügbar" : all.length
      ? (queue.page * PAGE_SIZE + 1) + "–" + Math.min((queue.page + 1) * PAGE_SIZE, all.length) + " von " + all.length + " Problemen"
      : "0 Probleme";
    $("attention-prev").disabled = queue.page === 0 || !queue.available;
    $("attention-next").disabled = queue.page >= pages - 1 || !queue.available;
  }
  function emptyState(title, description) {
    const el = node("div", "problem-empty");
    el.append(node("h3", "", title), node("p", "", description));
    return el;
  }
  function openDialog(preset, area = "all") {
    queue.preset = PRESETS[preset] ? preset : "all";
    queue.area = area || "all";
    queue.severity = "all";
    queue.mineOn = false;
    queue.page = 0;
    renderProblems();
    if (!problemsDlg) {
      dialogOpener = document.activeElement;
      problemsDlg = window.stackDialog.open(layout, {
        className: "problems-dialog", returnFocusTo: dialogOpener, initialFocus: "#attention-close",
        onClose: () => { problemsDlg = null; holder.append(layout); clearHash(); },
      });
    } else $("attention-close").focus();
  }
  // #probleme bzw. #probleme=<key> und #bereich=<slug> sind Adressen des Dialogs — die Kacheln
  // und Bereichszeilen sind echte Links und lassen sich teilen oder in einem neuen Tab öffnen.
  function routeFromHash() {
    const m = /^#probleme(?:=([a-z]+))?$/.exec(location.hash);
    if (m) return openDialog(m[1] || "all");
    const area = /^#bereich=([a-z][a-z0-9-]*)$/.exec(location.hash);
    if (area) openDialog("all", area[1]);
  }
  function clearHash() {
    if (/^#(probleme|bereich=)/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  }
  window.addEventListener("hashchange", routeFromHash);
  $("attention-close").addEventListener("click", () => problemsDlg?.close("close"));
  function changeProblemPage() { renderProblems(); $("attention-body").scrollTop = 0; }
  $("severity-filter").addEventListener("change", (ev) => { queue.severity = ev.target.value; queue.page = 0; changeProblemPage(); });
  $("preset-filter").addEventListener("change", (ev) => { queue.preset = ev.target.value; queue.page = 0; changeProblemPage(); });
  $("area-filter").addEventListener("change", (ev) => { queue.area = ev.target.value; queue.page = 0; changeProblemPage(); });
  $("mine-toggle").addEventListener("click", () => { queue.mineOn = !queue.mineOn; queue.page = 0; changeProblemPage(); });
  $("attention-prev").addEventListener("click", () => { queue.page = Math.max(0, queue.page - 1); changeProblemPage(); });
  $("attention-next").addEventListener("click", () => { queue.page++; changeProblemPage(); });
  $("attention-refresh").addEventListener("click", loadAttention);
  $("attention-context-clear").addEventListener("click", () => {
    if (window.stackShell) window.stackShell.setCustomer(null);
    else { activeCustomer = null; const url = new URL(location.href); url.searchParams.delete("customer"); history.replaceState(null, "", url); queue.page = 0; loadAttention(); }
  });

  // Die zwei Ticketzahlen laden mit jeder Aktualisierung der Queue mit (gleicher Takt, gleicher
  // Kunde), scheitern aber für sich: ohne Service Desk bleibt die Problemübersicht stehen.
  async function loadMyTickets() {
    if (!moduleAllowed("tickets")) return;
    const id = ++ticketsRequest;
    const params = new URLSearchParams();
    if (activeCustomer?.id) params.set("customer", activeCustomer.id);
    try {
      const data = await json("/api/console/my-tickets" + (params.size ? "?" + params : ""));
      if (id !== ticketsRequest) return;
      const ok = Number.isInteger(data.assigned) && Number.isInteger(data.groups);
      Object.assign(myTickets, { loaded: true, available: ok, assigned: ok ? data.assigned : 0, groups: ok ? data.groups : 0, hasGroups: data.hasGroups === true, canCreate: data.canCreate === true });
    } catch {
      if (id !== ticketsRequest) return;
      Object.assign(myTickets, { loaded: true, available: false, canCreate: false });
    }
    $("mine-panel").setAttribute("aria-busy", "false");
    renderMyTickets(); renderHeadActions(); renderCalm();
  }

  async function loadDeadlines() {
    const id = ++deadlinesRequest;
    const params = new URLSearchParams({ days: "30", count: "1" });
    if (activeCustomer?.id) params.set("customer", activeCustomer.id);
    try {
      const data = await json("/api/console/deadlines?" + params);
      if (id !== deadlinesRequest) return;
      const ok = Number.isInteger(data.due30) && Array.isArray(data.degraded);
      Object.assign(deadlines, { loaded: true, available: ok, due30: ok ? data.due30 : 0, overdue: Number.isInteger(data.overdue) ? data.overdue : 0, degraded: ok ? data.degraded : [] });
    } catch {
      if (id !== deadlinesRequest) return;
      Object.assign(deadlines, { loaded: true, available: false });
    }
    renderDeadlines(); renderCalm();
  }

  async function loadAttention() {
    attentionStarted = true;
    loadMyTickets();
    loadDeadlines();
    const id = ++requestNumber;
    currentRequest?.abort();
    const controller = new AbortController();
    currentRequest = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    const busy = (on) => ["worklist", "problems-panel", "attention-body"].forEach((el) => $(el).setAttribute("aria-busy", String(on)));
    busy(true);
    $("attention-refresh").disabled = true;
    if (!queue.loaded) { renderWorklist(); if (dialogOpen()) renderProblems(); }
    const params = new URLSearchParams();
    if (activeCustomer?.id) params.set("customer", activeCustomer.id);
    // Ein Fan-out statt zwei (A7-Audit): der Server liefert „alles" und „meine Arbeit" zusammen.
    params.set("includeMine", "1");
    try {
      const data = await json("/api/console/attention?" + params, { signal: controller.signal });
      if (id !== requestNumber) return;
      queue.loaded = true;
      queue.available = Array.isArray(data.items);
      queue.mineAvailable = Array.isArray(data.mine);
      queue.items = queue.available ? data.items : [];
      queue.mine = queue.mineAvailable ? data.mine : [];
      queue.restricted = queue.available && Array.isArray(data.restricted) ? data.restricted.filter((key) => typeof key === "string") : [];
      queue.degraded = queue.available && Array.isArray(data.degraded) ? data.degraded : [];
      if (!queue.mineAvailable) queue.mineOn = false;
      announce(queue.available ? queue.items.length + " offene Probleme, davon " + countBy(queue.items).critical + " kritisch." : "Problemübersicht momentan nicht verfügbar.");
    } catch {
      if (id !== requestNumber) return;
      Object.assign(queue, { loaded: true, available: false, mineAvailable: false, items: [], mine: [], degraded: [], restricted: [], mineOn: false });
      announce("Problemübersicht momentan nicht verfügbar.");
    } finally {
      clearTimeout(timer);
      if (id === requestNumber) { busy(false); $("attention-refresh").disabled = false; }
    }
    renderWorklist();
    if (dialogOpen()) renderProblems();
  }

  // --- Katalog ----------------------------------------------------------------------------------
  // Favoriten stehen als eigene Gruppe oben, beide Gruppen in der festen Katalog-Reihenfolge
  // (Nutzerentscheidung: nie nach Nutzung umsortieren). Eine Karte steht nur in einer Gruppe.
  function placeCards() {
    const favGrid = $("favorites-grid"), mainGrid = $("module-grid");
    const focused = document.activeElement;
    cards.forEach((card) => {
      const target = favorites.includes(card.dataset.slug) && allowed(card) ? favGrid : mainGrid;
      if (card.parentNode !== target) target.append(card);
    });
    if (focused && focused !== document.activeElement && document.contains(focused)) focused.focus();
  }
  function applyFilter() {
    const q = $("module-search").value.trim().toLocaleLowerCase("de");
    let visible = 0, visibleFav = 0;
    cards.forEach((card) => {
      const inCategory = category === "all" || card.dataset.group === category;
      const matches = (nameOf(card) + " " + card.querySelector(".desc").textContent).toLocaleLowerCase("de").includes(q);
      const show = allowed(card) && inCategory && matches;
      card.classList.toggle("hidden", !show);
      if (show) { visible++; if (card.parentNode === $("favorites-grid")) visibleFav++; }
    });
    $("favorites-group").classList.toggle("hidden", visibleFav === 0);
    $("all-apps-title").textContent = visibleFav ? (category === "all" ? "Weitere Apps" : "Weitere Apps: " + titles[category]) : titles[category];
    $("all-apps-title").parentNode.classList.toggle("hidden", visible - visibleFav === 0);
    $("module-search-status").textContent = visible + (visible === 1 ? " App" : " Apps") + (q ? " gefunden für „" + q + "“." : " in " + titles[category] + ".");
    $("module-empty").classList.toggle("hidden", visible !== 0);
    filters.forEach((button) => {
      const on = button.dataset.filter === category;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-pressed", String(on));
    });
    document.querySelectorAll("[data-count]").forEach((el) => {
      const group = el.dataset.count;
      el.textContent = cards.filter((card) => allowed(card) && (group === "all" || group === card.dataset.group)).length;
    });
  }
  filters.forEach((button) => button.addEventListener("click", () => { category = button.dataset.filter; applyFilter(); }));
  $("module-search").addEventListener("input", applyFilter);
  // „Suchen oder Befehl“ im Kopf: gleicher Weg wie der Suchknopf der Kopfleiste (die Shell besitzt die Palette).
  $("dash-palette").addEventListener("click", () => document.querySelector("header.app-header .shell-search")?.click());
  $("module-reset").addEventListener("click", () => { category = "all"; $("module-search").value = ""; applyFilter(); $("module-search").focus(); });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "/" || ev.ctrlKey || ev.metaKey || ev.altKey || ev.defaultPrevented || dialogOpen() || window.stackDialog?.isOpen()) return;
    if (document.activeElement?.matches("input, textarea, select, [contenteditable=true]")) return;
    ev.preventDefault();
    $("module-search").focus();
  });

  const STAR = (filled) => stackIcon("star", 18, { filled });
  function renderFavorites() {
    document.querySelectorAll("[data-favorite]").forEach((button) => {
      const slug = button.dataset.favorite, isFavorite = favorites.includes(slug), name = nameOf(bySlug.get(slug));
      button.setAttribute("aria-pressed", String(isFavorite));
      button.setAttribute("aria-label", name + (isFavorite ? " aus Favoriten entfernen" : " als Favorit speichern"));
      button.title = isFavorite ? "Aus Favoriten entfernen" : "Als Favorit speichern";
      button.firstElementChild.innerHTML = STAR(isFavorite);
      button.disabled = saving;
    });
  }
  document.querySelectorAll("[data-favorite]").forEach((button) => button.addEventListener("click", async () => {
    if (saving) return;
    const message = $("favorite-status");
    if (!navAvailable) {
      message.textContent = "Favoriten sind gerade nicht verfügbar. Bitte versuche es später erneut.";
      message.classList.remove("hidden");
      return;
    }
    const slug = button.dataset.favorite;
    const next = favorites.includes(slug) ? favorites.filter((s) => s !== slug) : [...favorites, slug];
    saving = true;
    renderFavorites();
    try {
      const result = await json("/api/console/prefs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ favorites: next }) });
      favorites = Array.isArray(result.prefs?.favorites) ? result.prefs.favorites : next;
      message.classList.add("hidden");
      placeCards();
      applyFilter();
      announce(favorites.includes(slug) ? nameOf(bySlug.get(slug)) + " steht jetzt bei den Favoriten." : nameOf(bySlug.get(slug)) + " aus den Favoriten entfernt.");
      window.stackShell?.refreshNav();
    } catch (err) {
      message.textContent = "Favorit konnte nicht gespeichert werden. " + friendlyFetchError(err);
      message.classList.remove("hidden");
    } finally {
      saving = false;
      renderFavorites();
      // Die Karte ist in die andere Gruppe gewandert — der Fokus bleibt auf ihrem Stern.
      if (!button.closest(".hidden")) button.focus();
    }
  }));

  async function loadNav() {
    try {
      const data = await json("/api/console/nav");
      if (!Array.isArray(data.modules)) throw new Error("Invalid navigation");
      navAvailable = true;
      username = typeof data.user?.username === "string" ? data.user.username : "";
      allowedModules = new Set(data.modules.filter((m) => m && m.allowed !== false).map((m) => m.slug));
      data.modules.forEach((mod) => { const card = bySlug.get(mod.slug); if (card) card.dataset.allowed = String(mod.allowed !== false); });
      if (!saving) favorites = Array.isArray(data.prefs?.favorites) ? data.prefs.favorites : [];
    } catch { navAvailable = false; }
    navDone = true;
    placeCards();
    renderFavorites();
    applyFilter();
    renderWorklist();
    if (dialogOpen()) renderProblems();
  }

  document.addEventListener("stack:customer", (ev) => {
    const next = ev.detail || null;
    const changed = String(next?.id || "") !== String(activeCustomer?.id || "");
    activeCustomer = next;
    if (changed) { queue.page = 0; loadAttention(); }
    else if (dialogOpen()) renderProblems();
  });

  // Nur bei sichtbarem Tab pollen (A7-Audit); beim Zurückkommen sofort frisch laden. Bei offenem
  // Dialog bleibt die Liste stehen (Fokus, Seite und Lesestelle) — dort lädt „Aktualisieren".
  let attentionTimer = null;
  function startAttentionPolling() {
    if (!attentionTimer) attentionTimer = setInterval(() => { if (!dialogOpen()) loadAttention(); }, 60000);
  }
  function stopAttentionPolling() {
    clearInterval(attentionTimer);
    attentionTimer = null;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { startAttentionPolling(); if (!dialogOpen()) loadAttention(); }
    else stopAttentionPolling();
  });
  if (document.visibilityState === "visible") startAttentionPolling();
  window.addEventListener("focus", () => { if (!dialogOpen() && !saving) loadNav(); });
  applyFilter();
  renderFavorites();
  renderWorklist();
  routeFromHash();
  loadNav();
  // Erstladen erst nach dem Start der Kopfleiste: sie liest den aktiven Kunden bei DOMContentLoaded aus dem
  // Sitzungsspeicher und meldet ihn per stack:customer (der Empfänger oben lädt dann selbst). Sofort zu laden
  // hieß bei aktivem Kunden zweimal laden, erst ohne und dann mit Kunde: zwei Abrufe von my-tickets und
  // deadlines je Seitenaufruf, bei 30 je Minute war nach 15 Aufrufen Schluss (Durchklick 2026-12-08, F2).
  // app-shell.js steht im Dokument vor diesem Skript, sein Empfänger für DOMContentLoaded läuft also zuerst.
  const firstAttention = () => { if (!attentionStarted) loadAttention(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", firstAttention);
  else firstAttention();
})();
