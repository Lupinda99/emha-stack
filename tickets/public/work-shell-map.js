// work-shell-map.js — reine Logik der Arbeitsfläche des Service Desk (Tickets-Leiste, Paket R, 2026-09-30):
// welche Adresse volle Breite bekommt, welcher Eintrag der Seitenleiste aktiv ist, wie der Umfang einer Liste
// heißt, was in „Zuletzt besucht" geschrieben wird, wie ein Stern (data-fav) gelesen wird und welche Einträge die
// Leiste, die Auswertungs-Reiter und die Einstellungs-Unternavigation zeigen.
// Ohne DOM und ohne app.js (Rechte und Seitentitel reichen die Aufrufer herein), geprüft in
// test/work-shell-map.test.js (window.ticketsWorkShell im Browser, module.exports in Node).
(function (root) {
  "use strict";

  const ID = "[1-9]\\d{0,8}";
  const FAV_TICKET = new RegExp(`^ticket:(${ID})$`);
  const TICKET_ID = new RegExp(`^${ID}$`);

  // Hash → { parts, query }. Alles vor „?" ist der Pfad; ein leerer Hash ist die Startansicht (Liste).
  function parseHash(hash) {
    const raw = String(hash || "").replace(/^#\/?/, "");
    const qi = raw.indexOf("?");
    const path = qi < 0 ? raw : raw.slice(0, qi);
    const query = new URLSearchParams(qi < 0 ? "" : raw.slice(qi + 1));
    return { parts: path.split("/").filter(Boolean), query };
  }
  const queryString = (hash) => { const i = String(hash || "").indexOf("?"); return i < 0 ? "" : String(hash).slice(i + 1); };

  // Seiten außerhalb der Arbeitsansichten (Schlüssel wie PAGES in app.js; der Test prüft, dass keiner fehlt).
  const EVAL_KEYS = ["abrechnung", "report", "stats", "monatsbericht", "wiederkehrend"];
  // Einstellungen (Audit B, Paket W1-T, 2026-11-13): sechs Bereiche mit je eigener Adresse (#/<bereich>[/<unterseite>]).
  // Die Bereiche stehen als Reiter unter dem Kopf, die Unterseiten eines Bereichs als Pillen darunter (keine zweite
  // Navigationsspalte). `page` ist der Schlüssel in PAGES (app.js: Titel, Recht, Renderer), `sub` das Adressstück.
  // LEGACY_SETTINGS sind die früheren Adressen, die auf die neue weiterleiten (legacyRedirect).
  const SETTINGS_AREAS = [
    { key: "service-level", title: "Service-Level", tabs: [
      { page: "sla", sub: "zeiten", intro: "Standardwerte für Reaktions- und Lösungszeit, wenn ein Vertrag nichts anderes regelt." },
      { page: "slacal", sub: "geschaeftszeiten", intro: "Geschäftszeiten, Feiertage und freie Tage, nach denen die SLA-Uhr läuft." },
    ] },
    { key: "eingang", title: "Eingang", tabs: [
      { page: "email", sub: "email", intro: "Postfächer, Regeln für eingehende Mails und die Signatur unter jeder Antwort." },
      { page: "telefonie", sub: "telefonie", intro: "Telefonanlagen verbinden, damit Anrufe als Tätigkeit oder Ticket landen." },
      { page: "customers", sub: "formulare", intro: "Meldeformulare, über die Kunden Störungen melden." },
    ] },
    { key: "ablaeufe", title: "Abläufe", tabs: [
      { page: "automationen", sub: "automationen", intro: "Regeln, die Tickets automatisch zuweisen, einordnen oder beantworten." },
      { page: "wartungsplaene", sub: "wiederkehrend", intro: "Tickets, die in festem Takt automatisch entstehen, etwa die monatliche Serverprüfung." },
      { page: "alarme", sub: "alarme", intro: "Wie Alarme aus Monitoring und RMM zu Tickets werden." },
      { page: "kundenantwort", sub: "kundenantwort", intro: "Was passiert, wenn ein Kunde auf ein erledigtes Ticket antwortet." },
      { page: "berichtsversand", sub: "berichte", intro: "Automatischer Versand der Monatsberichte an die Kunden." },
    ] },
    { key: "stammdaten", title: "Stammdaten", tabs: [
      { page: "kategorien", sub: "kategorien", intro: "Kategorien und Tags, mit denen Tickets eingeordnet und gefunden werden." },
      { page: "teams", sub: "teams", intro: "Teams sind Warteschlangen neben der Person, zum Beispiel Werkstatt oder Ad-hoc." },
      { page: "vorlagen", sub: "vorlagen", intro: "Ticket-Vorlagen füllen ein neues Ticket vor." },
      { page: "textvorlagen", sub: "textbausteine", intro: "Textbausteine für Antworten und Notizen, persönlich oder fürs Team." },
      { page: "artikel", sub: "artikel", intro: "Artikel, die in Angeboten und beim Material am Ticket zur Auswahl stehen." },
      { page: "zeitarten", sub: "zeitarten", intro: "Zeitarten, mit denen Tätigkeiten gebucht und abgerechnet werden." },
    ] },
    { key: "ortung", title: "Ortung & Besuche", tabs: [
      { page: "ortung", sub: "", intro: "Büro, Regeln und Kundenorte für die automatische Erfassung von Besuchen." },
    ] },
    { key: "erweitert", title: "Erweitert", tabs: [
      { page: "ki", sub: "ki", intro: "KI-Einordnung neuer Tickets: Vorschläge, Übernahme und Kostenbremse." },
      { page: "api", sub: "api", intro: "Schlüssel und Webhooks für Anbindungen an andere Systeme." },
    ] },
  ];
  // Frühere Adressen (ein Segment) → Seite. admin war die lange Sammelseite; sie führt zum ersten Bereich.
  const LEGACY_SETTINGS = { admin: "sla", email: "email", telefonie: "telefonie", api: "api", customers: "customers", automationen: "automationen",
    wartungsplaene: "wartungsplaene", kategorien: "kategorien", zeitarten: "zeitarten", textvorlagen: "textvorlagen" };
  const SETTINGS_KEYS = SETTINGS_AREAS.flatMap((a) => a.tabs.map((t) => t.page));
  const AREA_KEYS = SETTINGS_AREAS.map((a) => a.key);
  const areaByKey = (k) => SETTINGS_AREAS.find((a) => a.key === k) || null;
  // Seite (PAGES-Schlüssel) → { area, tab }.
  function settingsLocation(page) {
    for (const area of SETTINGS_AREAS) {
      const tab = area.tabs.find((t) => t.page === page);
      if (tab) return { area, tab };
    }
    return null;
  }
  // Kanonische Adresse einer Seite: #/eingang/telefonie, #/ortung.
  function settingsHref(page) {
    const loc = settingsLocation(page);
    return loc ? `#/${loc.area.key}${loc.tab.sub ? `/${loc.tab.sub}` : ""}` : "";
  }
  // Frühere oder direkte Seiten-Adresse → neue Adresse (Query bleibt), sonst null. #/admin, #/telefonie, #/sla …
  function legacyRedirect(hash) {
    const { parts } = parseHash(hash);
    const seg = parts[0];
    if (!seg || parts.length > 1 || AREA_KEYS.includes(seg)) return null;
    const page = LEGACY_SETTINGS[seg] || (SETTINGS_KEYS.includes(seg) ? seg : "");
    if (!page) return null;
    const q = queryString(hash);
    return `${settingsHref(page)}${q ? `?${q}` : ""}`;
  }
  // Bereich + Unterseite aus der Adresse → die Seite (PAGES-Schlüssel). Ohne passende Unterseite die erste erlaubte.
  function resolveSettingsPage(areaKey, sub, allowed) {
    const area = areaByKey(areaKey);
    if (!area) return null;
    allowed = typeof allowed === "function" ? allowed : () => true;
    const hit = sub ? area.tabs.find((t) => t.sub === sub) : null;
    if (hit) return hit.page;
    const first = area.tabs.find((t) => allowed(t.page));
    return (first || area.tabs[0]).page;
  }
  const isSettingsArea = (key) => AREA_KEYS.includes(key);
  const PLAIN_KEYS = ["projekte", "angebote", "contracts", "besuche", "papierkorb"];
  const ALIASES = { verwaltung: "report" };
  const PAGE_KEYS = new Set([...EVAL_KEYS, ...SETTINGS_KEYS, ...AREA_KEYS, ...Object.keys(LEGACY_SETTINGS), ...PLAIN_KEYS, ...Object.keys(ALIASES)]);
  const pageKeyOf = (seg) => ALIASES[seg] || seg;

  // Volle Breite (main.page-work): Liste, Akte, Board, Planung und was sonst als Liste gerendert wird (leerer
  // Hash, #/new, unbekannte Pfade). Projekte, Angebote, Verträge, Auswertung und Einstellungen behalten die
  // heutige Breite.
  function isWorkRoute(hash) {
    const { parts } = parseHash(hash);
    return !(parts[0] && PAGE_KEYS.has(parts[0]));
  }

  // --- Umfang einer Liste ------------------------------------------------------------------------
  // Die Liste, unter der eine Akte steht, wenn keine geöffnet war (Pfad „Service Desk › Alle Tickets › T-…“).
  const DEFAULT_LIST_HASH = "#/tickets?umfang=alle";
  const SLA_BROKEN = new Set(["gerissen", "verletzt"]);
  const SLA_DANGER = new Set(["gefaehrdet", "gefährdet", "gefahr"]);
  const SLA_SOON = new Set(["bald", "bald_faellig"]);
  const SCOPE_LABEL = { mir: "Mir zugewiesen", gruppen: "Meine Teams", alle: "Alle Tickets", unassigned: "Nicht zugewiesen", sla: "SLA gerissen" };

  // Query einer Liste → { key: mir|gruppen|alle|unassigned|sla|view, view, extras }. extras = die Adresse legt
  // zusätzlich eine Person oder einen Tag fest (Offboarding, Kachel „Heute erfasst"): der Eintrag gilt dann nur
  // als „darunter".
  function scopeOf(query) {
    const p = query instanceof URLSearchParams ? query : new URLSearchParams(query || "");
    const hasQuery = [...p.keys()].length > 0;
    const view = (p.get("view") || "").trim();
    const extras = !!((p.get("assignee") || "").trim() || (p.get("timeDay") || "").trim());
    if (view === "mine") return { key: "mir", view: "", extras };
    if (view === "unassigned") return { key: "unassigned", view: "", extras };
    if (view) return { key: "view", view, extras };
    const umfang = (p.get("umfang") || "").trim();
    let key;
    if (umfang === "gruppen" || umfang === "alle" || umfang === "mir") key = umfang;
    else if (umfang) key = "mir"; // unbekannter Wert: die Liste fällt auf „mir" zurück
    else key = hasQuery ? "alle" : "mir";
    const sla = (p.get("sla") || "").trim().toLowerCase();
    if (key === "alle" && p.get("unassigned") === "1") key = "unassigned";
    else if (key === "alle" && SLA_BROKEN.has(sla)) key = "sla";
    return { key, view: "", extras };
  }

  function dayLabel(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
  }

  // Name des Umfangs für Titel und Pfad. ctx: { today, viewLabel(viewKey) → Name | "", nameOf(username) → Anzeigename }.
  function scopeInfo(query, ctx) {
    ctx = ctx || {};
    const p = new URLSearchParams(query || "");
    const s = scopeOf(p);
    let label = SCOPE_LABEL[s.key] || "";
    if (s.key === "view") label = (ctx.viewLabel && ctx.viewLabel(s.view)) || "Ansicht";
    const assignee = (p.get("assignee") || "").trim();
    const timeDay = (p.get("timeDay") || "").trim();
    if (assignee) {
      const name = (ctx.nameOf && ctx.nameOf(assignee.split(",")[0])) || assignee;
      label = `Tickets von ${name}`;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(timeDay)) {
      label = p.get("timeAuthor") === "me" && timeDay === ctx.today ? "Heute erfasst" : `Erfasst am ${dayLabel(timeDay)}`;
    } else if (s.key === "alle" && !s.extras) {
      const sla = (p.get("sla") || "").trim().toLowerCase();
      if (SLA_DANGER.has(sla)) label = "SLA in Gefahr";
      else if (SLA_SOON.has(sla)) label = "SLA bald fällig";
    }
    return { key: s.key, view: s.view, extras: s.extras, label: label || "Service Desk" };
  }

  // --- Aktiver Eintrag ---------------------------------------------------------------------------
  // Hash → { key, exact, view }. exact = die Seite ist genau die des Eintrags (aria-current="page"), sonst liegt
  // sie darunter (aria-current="true"): die Akte unter dem Umfang der zuletzt geöffneten Liste, eine Projekt- oder
  // Angebotsakte unter Projekte/Angebote, eine Liste mit zusätzlicher Person/Tag unter ihrem Umfang.
  function activeNav(hash, ctx) {
    const { parts, query } = parseHash(hash);
    const [a, b] = parts;
    if (!a || a === "tickets" || a === "board" || a === "planung" || !PAGE_KEYS.has(a)) {
      if (a === "tickets" && b && TICKET_ID.test(b)) {
        // Ohne vorherige Liste (frischer Aufruf aus einer Mail oder aus doku) gilt DEFAULT_LIST_HASH — dieselbe Quelle wie
        // der Pfad der Akte (listScopeCrumb in app.js), damit Leiste und Pfad nie auseinanderlaufen.
        const last = scopeOf(queryString((ctx && ctx.lastListHash) || DEFAULT_LIST_HASH));
        return { key: last.key, exact: false, view: last.view };
      }
      const s = scopeOf(query);
      return { key: s.key, exact: !s.extras, view: s.view };
    }
    const page = pageKeyOf(a);
    if (page === "projekte") return { key: "projekte", exact: parts.length === 1 && !query.get("id") };
    if (page === "angebote") return { key: "angebote", exact: parts.length === 1 && !query.get("id") };
    if (page === "contracts") return { key: "contracts", exact: true };
    if (page === "besuche") return { key: "besuche", exact: !query.get("status") };
    if (page === "papierkorb") return { key: "papierkorb", exact: true };
    if (EVAL_KEYS.includes(page)) return { key: "auswertung", exact: !(page === "abrechnung" && b) };
    return { key: "settings", exact: true };
  }

  // Stern und Verlauf ---------------------------------------------------------------------------
  // #/tickets/35 (auch mit Query) → Ticket 35; alles andere wird nicht gemerkt.
  function historyTarget(hash) {
    const { parts } = parseHash(hash);
    if (parts[0] !== "tickets" || parts.length !== 2 || !TICKET_ID.test(parts[1])) return null;
    return { kind: "ticket", ref: parts[1] };
  }
  // data-fav="ticket:35" → { kind, ref, key } oder null.
  function parseFav(attr) {
    const m = FAV_TICKET.exec(String(attr || "").trim());
    return m ? { kind: "ticket", ref: m[1], key: `ticket:${m[1]}` } : null;
  }

  // --- Einträge der Seitenleiste -----------------------------------------------------------------
  const SCOPE_ITEMS = [
    { key: "mir", label: "Mir zugewiesen", href: "#/tickets?umfang=mir", icon: "user", count: "mineCount" },
    { key: "gruppen", label: "Meine Teams", href: "#/tickets?umfang=gruppen", icon: "users", count: "groupsCount" },
    { key: "alle", label: "Alle Tickets", href: "#/tickets?umfang=alle", icon: "list", count: "allActiveCount" },
    { key: "unassigned", label: "Nicht zugewiesen", href: "#/tickets?umfang=alle&unassigned=1", icon: "inbox", count: "unassignedCount" },
    { key: "sla", label: "SLA gerissen", href: "#/tickets?umfang=alle&sla=gerissen", icon: "alert", count: "slaViolatedCount", danger: true },
  ];
  const PLAIN_ITEMS = [
    { key: "projekte", label: "Projekte", href: "#/projekte", icon: "folder", page: "projekte" },
    { key: "angebote", label: "Angebote", href: "#/angebote", icon: "file-text", page: "angebote" },
    { key: "contracts", label: "Serviceverträge", href: "#/contracts", icon: "shield-check", page: "contracts" },
    // Ortung: zu bestätigende Besuche der angemeldeten Person (Zahl aus /api/dashboard).
    { key: "besuche", label: "Besuche", href: "#/besuche", icon: "pin", page: "besuche", count: "visitsOpenCount" },
  ];

  // Die Zahl „alle aktiven" (Status neu/offen/wartet): /api/dashboard liefert sie als allActiveCount, ältere
  // Server als openTotal.
  function countOf(item, counts) {
    if (!counts || typeof counts !== "object") return null;
    let n = counts[item.count];
    if (item.count === "allActiveCount" && n == null) n = counts.openTotal;
    return Number.isFinite(Number(n)) && n != null ? Number(n) : null;
  }

  const firstAllowed = (keys, allowed) => keys.find((k) => allowed(k)) || null;

  // allowed(pageKey) → darf die Person die Seite öffnen (PAGES[key].perm in app.js).
  function navModel({ hash, lastListHash, counts, allowed }) {
    allowed = typeof allowed === "function" ? allowed : () => true;
    const cur = activeNav(hash, { lastListHash });
    const current = (key) => (cur.key === key ? (cur.exact ? "page" : "true") : null);
    const main = SCOPE_ITEMS.map((it) => {
      const n = countOf(it, counts);
      const out = { key: it.key, label: it.label, href: it.href, icon: it.icon, current: cur.key === "view" ? null : current(it.key), count: n, showZero: true };
      // Die frühere Kachel nannte unter „SLA gerissen“ auch „N bald fällig“ — jetzt im Hinweistext des Eintrags
      // (die Liste dazu: Ansicht „SLA in Gefahr“).
      const soon = it.danger && counts && Number(counts.slaSoonCount) > 0 ? `, ${Number(counts.slaSoonCount)} bald fällig` : "";
      // Die Zahl sagt, was sie zählt (TK-03): die Zuständigkeits-Einträge zählen aktive Tickets (neu, offen, wartet auf Kunde),
      // nicht gelöste und geschlossene — das Board zeigt diese Menge als „N aktiv“.
      const what = `${n} ${n === 1 ? "aktives Ticket" : "aktive Tickets"}`;
      if (it.danger && n > 0) { out.tone = "danger"; out.glyph = "✕"; out.srPrefix = "Gerissen: "; out.title = `${it.label}: ${n} ${n === 1 ? "Ticket" : "Tickets"}${soon}`; }
      else if (n != null) { out.srPrefix = "Aktive Tickets: "; out.title = it.danger ? `${it.label}: ${n} Tickets${soon}` : `${it.label}: ${what}${soon}`; }
      return out;
    });
    for (const it of PLAIN_ITEMS) {
      if (!allowed(it.page)) continue;
      const entry = { key: it.key, label: it.label, href: it.href, icon: it.icon, current: current(it.key) };
      const n = it.count ? countOf(it, counts) : null;
      if (n) { entry.count = n; entry.srPrefix = "Zu bestätigen: "; entry.title = `${it.label} (${n} zu bestätigen)`; }
      main.push(entry);
    }
    const evalFirst = firstAllowed(EVAL_KEYS, allowed);
    if (evalFirst) main.push({ key: "auswertung", label: "Auswertung", href: `#/${evalFirst}`, icon: "chart", current: current("auswertung") });
    const settingsFirst = firstAllowed(SETTINGS_KEYS, allowed);
    const bottom = [];
    // Papierkorb (Design-Welle 5): nur mit „Tickets löschen“ (PAGES.papierkorb.perm), unten über den Einstellungen.
    if (allowed("papierkorb")) bottom.push({ key: "papierkorb", label: "Papierkorb", href: "#/papierkorb", icon: "trash", current: current("papierkorb") });
    if (settingsFirst) bottom.push({ key: "settings", label: "Einstellungen", href: settingsHref(settingsFirst), icon: "gear", current: current("settings") });
    return { main, bottom };
  }

  // Gruppe „Ansichten": Einträge von sidebarViewItems() (saved-views.js) → Leisteneinträge. Aktiv ist die Ansicht,
  // deren view-Schlüssel die Adresse trägt (aus href gelesen); hat der href keinen, gilt das current der Quelle.
  const viewParamOf = (href) => (parseHash(href).query.get("view") || "").trim();
  function viewItems(items, hash) {
    const { parts, query } = parseHash(hash);
    const onList = !parts[0] || parts[0] === "tickets" || parts[0] === "board" || parts[0] === "planung";
    const hashView = onList && !(parts[0] === "tickets" && parts[1]) ? (query.get("view") || "").trim() : "";
    return (Array.isArray(items) ? items : []).filter((it) => it && it.href && it.label).map((it) => {
      const own = viewParamOf(it.href);
      const isCurrent = own ? own === hashView : !!it.current && onList && !(parts[0] === "tickets" && parts[1]);
      return { key: String(it.key == null ? it.href : it.key), label: String(it.label), href: String(it.href), icon: "eye", current: isCurrent ? "page" : null };
    });
  }

  // --- Reiter ------------------------------------------------------------------------------------
  // Liste · Board · Planung — die Reiter nehmen den Query-Teil der Auswahl mit (wie früher das Segment).
  function listTabs(tab, query) {
    const q = query ? `?${String(query).replace(/^\?/, "")}` : "";
    return [
      { key: "tickets", label: "Liste", href: `#/tickets${q}`, current: tab === "tickets" },
      { key: "board", label: "Board", href: `#/board${q}`, current: tab === "board" },
      { key: "planung", label: "Planung", href: `#/planung${q}`, current: tab === "planung" },
    ];
  }
  // Auswertung: ein Kopf mit Reitern Abrechnung · Leistungsnachweis · Berichte · Monatsberichte (Recht je Reiter).
  // pages: PAGES aus app.js (title); allowed(pageKey) prüft das Recht. activeKey: Schlüssel der offenen Seite.
  function evalTabs(activeKey, pages, allowed) {
    allowed = typeof allowed === "function" ? allowed : () => true;
    return EVAL_KEYS.filter((k) => pages && pages[k] && allowed(k)).map((k) => ({ key: k, label: pages[k].title, href: `#/${k}`, current: k === activeKey }));
  }
  // Einstellungen: Bereiche als Reiter unter dem Kopf (nur Bereiche mit mindestens einer erlaubten Seite).
  function settingsAreaTabs(activePage, allowed) {
    allowed = typeof allowed === "function" ? allowed : () => true;
    const cur = settingsLocation(activePage);
    return SETTINGS_AREAS.filter((a) => a.tabs.some((t) => allowed(t.page))).map((a) => {
      const first = a.tabs.find((t) => allowed(t.page));
      return { key: a.key, label: a.title, href: settingsHref(first.page), current: !!cur && cur.area.key === a.key };
    });
  }
  // Unterseiten des Bereichs der aktiven Seite als Pillen; label(page) liefert den Namen (PAGES[page].title).
  // Ein Bereich mit nur einer erlaubten Seite braucht keine Pillen.
  function settingsSubTabs(activePage, allowed, label) {
    allowed = typeof allowed === "function" ? allowed : () => true;
    const loc = settingsLocation(activePage);
    if (!loc) return [];
    const list = loc.area.tabs.filter((t) => allowed(t.page));
    if (list.length < 2) return [];
    return list.map((t) => ({ key: t.page, label: typeof label === "function" ? label(t.page) : t.page, href: settingsHref(t.page), current: t.page === activePage }));
  }
  const isSettingsPage = (key) => SETTINGS_KEYS.includes(key);
  const isEvalPage = (key) => EVAL_KEYS.includes(key);

  const api = {
    parseHash, isWorkRoute, scopeOf, scopeInfo, activeNav, historyTarget, parseFav, navModel, viewItems,
    listTabs, evalTabs, settingsAreaTabs, settingsSubTabs, settingsLocation, settingsHref, legacyRedirect, resolveSettingsPage, isSettingsArea, isSettingsPage, isEvalPage, countOf, DEFAULT_LIST_HASH,
    EVAL_KEYS, SETTINGS_AREAS, SETTINGS_KEYS, AREA_KEYS, LEGACY_SETTINGS, PLAIN_KEYS, SCOPE_ITEMS, SCOPE_LABEL,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ticketsWorkShell = api;
})(typeof window !== "undefined" ? window : globalThis);
