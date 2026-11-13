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
  const SETTINGS_GROUPS = [
    { title: "Allgemein", keys: ["admin", "email", "telefonie", "api", "ortung"] },
    { title: "Abläufe", keys: ["automationen", "wartungsplaene"] },
    { title: "Stammdaten", keys: ["kategorien", "zeitarten", "textvorlagen", "customers"] },
  ];
  const SETTINGS_KEYS = SETTINGS_GROUPS.flatMap((g) => g.keys);
  const PLAIN_KEYS = ["projekte", "angebote", "contracts", "besuche"];
  const ALIASES = { verwaltung: "report" };
  const PAGE_KEYS = new Set([...EVAL_KEYS, ...SETTINGS_KEYS, ...PLAIN_KEYS, ...Object.keys(ALIASES)]);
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
  const SCOPE_LABEL = { mir: "Mir zugewiesen", gruppen: "Meine Gruppen", alle: "Alle Tickets", unassigned: "Nicht zugewiesen", sla: "SLA gerissen" };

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
    { key: "gruppen", label: "Meine Gruppen", href: "#/tickets?umfang=gruppen", icon: "users", count: "groupsCount" },
    { key: "alle", label: "Alle Tickets", href: "#/tickets?umfang=alle", icon: "list", count: "allActiveCount" },
    { key: "unassigned", label: "Nicht zugewiesen", href: "#/tickets?umfang=alle&unassigned=1", icon: "inbox", count: "unassignedCount" },
    { key: "sla", label: "SLA gerissen", href: "#/tickets?umfang=alle&sla=gerissen", icon: "alert", count: "slaViolatedCount", danger: true },
  ];
  const PLAIN_ITEMS = [
    { key: "projekte", label: "Projekte", href: "#/projekte", icon: "folder", page: "projekte" },
    { key: "angebote", label: "Angebote", href: "#/angebote", icon: "file", page: "angebote" },
    { key: "contracts", label: "Serviceverträge", href: "#/contracts", icon: "contract", page: "contracts" },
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
      if (it.danger && n > 0) { out.tone = "danger"; out.glyph = "✕"; out.srPrefix = "Gerissen: "; out.title = `${it.label} (${n}${soon})`; }
      else if (n != null) { out.srPrefix = "Anzahl: "; out.title = `${it.label} (${n}${soon})`; }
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
    const bottom = settingsFirst ? [{ key: "settings", label: "Einstellungen", href: `#/${settingsFirst}`, icon: "gear", current: current("settings") }] : [];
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
  // Einstellungen: Gruppen der .side-nav mit den erlaubten Seiten. trashUrl: Papierkorb im Kundenstamm (oder "").
  function settingsNav(activeKey, pages, allowed, trashUrl) {
    allowed = typeof allowed === "function" ? allowed : () => true;
    const groups = SETTINGS_GROUPS.map((g) => ({
      title: g.title,
      items: g.keys.filter((k) => pages && pages[k] && allowed(k)).map((k) => ({ key: k, label: pages[k].title, href: `#/${k}`, current: k === activeKey })),
    })).filter((g) => g.items.length);
    if (trashUrl) groups.push({ title: "", items: [{ key: "trash", label: "Papierkorb", href: trashUrl, external: true, hint: "im Kundenstamm" }] });
    return groups;
  }
  const isSettingsPage = (key) => SETTINGS_KEYS.includes(key);
  const isEvalPage = (key) => EVAL_KEYS.includes(key);

  const api = {
    parseHash, isWorkRoute, scopeOf, scopeInfo, activeNav, historyTarget, parseFav, navModel, viewItems,
    listTabs, evalTabs, settingsNav, isSettingsPage, isEvalPage, countOf, DEFAULT_LIST_HASH,
    EVAL_KEYS, SETTINGS_GROUPS, SETTINGS_KEYS, PLAIN_KEYS, SCOPE_ITEMS, SCOPE_LABEL,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ticketsWorkShell = api;
})(typeof window !== "undefined" ? window : globalThis);
