// rmm-fleet-ui.js — Kopf und Reiter des RMM-Dashboards und die gemeinsamen Karten der Gerätegesundheit
// (Ninja-Umbau Welle 2, Paket C, 2026-09-30).
//
// Kopf: jede Seite des RMM-Dashboards (Überblick · Kunden · Geräte · Patching · Software · Alarme ·
// Aktivitäten) bekommt denselben `.page-head` „Dashboard" mit Knopf Konfiguration und die Reiter darunter.
// Die Seiten selbst bauen weiter einen einfachen `.view-header` (Titel, Einleitung, Aktionen) — ein
// Beobachter (withRmmTabs, Vorbild customer-tabs-ui.js) ersetzt ihn durch den gemeinsamen Kopf und
// rettet dabei ihre Aktionsknöpfe. Konfigurationsseiten (rmm-admin-ui.js) behalten ihren Kopf und ihre
// Seitenleiste; nur der Pfad heißt RMM › Konfiguration.
//
// Karten: Geräte-Betriebszustand, Gerätegesundheit und Ausgeführte Aktionen. Sie stehen im RMM-Dashboard
// (alle Kunden) und im Kunden-Überblick (ein Kunde) und lesen dieselbe Antwort (/api/rmm/fleet-summary,
// lib/rmm-health.js); die Zeilen und Ziele kommen aus public/rmm-health-map.js.

const RMM_ICONS = {
  dash: '<rect x="3" y="3" width="7" height="8" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  building: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10 21v-3h4v3"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-3.5M4 5v3.5h3.5M4 13a8 8 0 0 0 14.6 3.5M20 19v-3.5h-3.5"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
};
function rmmIcon(name, size = 18) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${RMM_ICONS[name] || ""}</svg>`;
}

// --- Zahlen (eine Anfrage je Seite, 20 s im Browser, 30 s auf dem Server) -----------------------------
let rmmSummaryCache = null;   // { at, promise, customer }
let rmmSummaryFresh = false;  // die nächste Anfrage geht mit ?frisch=1 (Zwischenspeicher des Servers umgehen)
function rmmFleetSummary(customerId = null, force = false) {
  const key = customerId ? String(customerId) : "";
  if (!force && !rmmSummaryFresh && rmmSummaryCache && rmmSummaryCache.customer === key && Date.now() - rmmSummaryCache.at < 20000) return rmmSummaryCache.promise;
  const query = [key ? `customer=${encodeURIComponent(key)}` : "", rmmSummaryFresh ? "frisch=1" : ""].filter(Boolean).join("&");
  rmmSummaryFresh = false;
  const promise = api(`/api/rmm/fleet-summary${query ? `?${query}` : ""}`);
  rmmSummaryCache = { at: Date.now(), promise, customer: key };
  promise.catch(() => { if (rmmSummaryCache && rmmSummaryCache.promise === promise) rmmSummaryCache = null; });
  return promise;
}
// Nach einer Aktion oder „Neu laden": Speicher im Browser leeren und die nächste Anfrage frisch stellen (Server: höchstens alle 5 s neu).
function rmmClearSummary() { rmmSummaryCache = null; rmmSummaryFresh = true; rmmTabCountsCache = null; }
// Karte statt Zahlen, wenn die Auswertung ausfällt — die übrigen Karten (Bedenkzeit, Neu gemeldet) bleiben nutzbar.
function rmmSummaryFailedHtml(what) {
  return `<section class="card"><div class="callout callout-danger" role="alert"><p class="m-0"><span aria-hidden="true">✕</span> ${escapeHtml(what)} konnte nicht geladen werden. Die Auswertung ist gerade nicht erreichbar.</p>
    <p class="mt-2 mb-0 mx-0"><button type="button" class="btn btn-ghost btn-sm" data-rmm-refresh>Erneut versuchen</button></p></div></section>`;
}
// Uhrzeit „14:22" für „Aktualisiert …".
function rmmClock(iso) {
  return new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

// --- Kopf und Reiter ------------------------------------------------------------------------------
const RMM_DASH_TABS = [
  { key: "lagebild", label: "Überblick", href: "#/rmm" },
  { key: "kunden", label: "Kunden", href: "#/rmm/kunden", count: "customers" },
  { key: "geraete", label: "Geräte", href: "#/rmm/geraete", count: "devices" },
  { key: "patching", label: "Patching", href: "#/rmm/patching" },
  { key: "programme", label: "Software", href: "#/rmm/programme", perm: "rmm.software.read" },
  { key: "alarme", label: "Alarme", href: "#/rmm/alarme", count: "alerts" },
  { key: "aktivitaeten", label: "Aktivitäten", href: "#/rmm/aktivitaeten" },
  // Monatsberichte (Audit B, Q5): sind keine Einstellung, sondern ein Bericht — bis 2026-11-13 unter Konfiguration.
  { key: "berichte", label: "Berichte", href: "#/rmm/monatsberichte" },
];
const RMM_DASH_DEFAULT_INTRO = "Alle Kunden auf einen Blick. Jede Zahl führt zur passenden Geräteliste.";
// Schlüssel, unter denen die Seiten withRmmTabs rufen (Überblick heißt „lagebild", Software „programme").
const rmmTabKey = (active) => ({ ueberblick: "lagebild", software: "programme" }[active] || active);

// Zahlen an den Reitern: Kunden mit Agent, Geräte, offene Alarme — je die Länge der Liste dahinter (eigene leichte Abfrage
// /api/rmm/tab-counts, 20 s im Browser; Review N2). Fehlt sie, stehen die Reiter ohne Zahl.
let rmmTabCountsCache = null;   // { at, promise }
function rmmTabCountsFetch() {
  if (rmmTabCountsCache && Date.now() - rmmTabCountsCache.at < 20000) return rmmTabCountsCache.promise;
  const promise = api("/api/rmm/tab-counts");
  rmmTabCountsCache = { at: Date.now(), promise };
  promise.catch(() => { if (rmmTabCountsCache && rmmTabCountsCache.promise === promise) rmmTabCountsCache = null; });
  return promise;
}
function rmmTabsHtml(active, counts = {}) {
  const key = rmmTabKey(active);
  const tabs = RMM_DASH_TABS.filter((t) => !t.perm || can(t.perm));
  return `<nav class="tabs rmm-tabs" aria-label="Dashboard-Bereiche">${tabs.map((t) => {
    const on = t.key === key;
    const n = t.count ? counts[t.count] : null;
    const show = n != null && !(t.count === "alerts" && n === 0);
    return `<a class="tab-btn${on ? " active" : ""}" href="${t.href}" data-rmm-tab="${t.key}"${on ? ' aria-current="page"' : ""}>${escapeHtml(t.label)}${show ? ` <span class="tab-count">${n}</span>` : ""}</a>`;
  }).join("")}</nav>`;
}
// Zähler nachtragen, sobald die Zahlen da sind (ohne den Kopf neu zu bauen).
function rmmApplyTabCounts(counts) {
  if (!counts) return;
  for (const t of RMM_DASH_TABS) {
    if (!t.count) continue;
    const a = view.querySelector(`.rmm-tabs [data-rmm-tab="${t.key}"]`);
    if (!a) continue;
    const n = counts[t.count];
    const want = n != null && !(t.count === "alerts" && n === 0) ? String(n) : "";
    let span = a.querySelector(".tab-count");
    if (!want) { if (span) span.remove(); continue; }
    if (!span) { a.insertAdjacentHTML("beforeend", ` <span class="tab-count"></span>`); span = a.querySelector(".tab-count"); }
    if (span.textContent !== want) span.textContent = want;
  }
}

function rmmDashHeadHtml(tab, { intro = "" } = {}) {
  const sep = '<span aria-hidden="true">›</span>';
  const config = can("rmm.view") ? `<a class="btn btn-ghost" href="#/rmm/konfiguration">${rmmIcon("gear", 16)} RMM-Einstellungen</a>` : "";
  return `<div class="view-header page-head rmm-head">
    <nav class="page-crumbs" aria-label="Pfad"><a href="#/rmm">RMM</a>${sep}<a href="#/rmm">Dashboard</a>${sep}<span aria-current="page">${escapeHtml(tab.label)}</span></nav>
    <div class="page-title-row">
      <div class="page-title"><span class="page-icon">${rmmIcon("dash", 20)}</span>
        <div><div class="page-title-line"><h1>${escapeHtml(tab.key === "lagebild" ? "Dashboard" : tab.label)}</h1></div>
          <p class="page-intro">${intro || escapeHtml(RMM_DASH_DEFAULT_INTRO)}</p></div></div>
      <div class="page-actions">${config}</div>
    </div>
  </div>`;
}

// Titel, die der Kopf schon sagt — jeder andere Titel einer eingebetteten Seite (Vorfall #12 …) bleibt
// als Unterüberschrift stehen.
const RMM_KNOWN_TITLES = ["Dashboard", "RMM", "Alarme", "Vorfälle", "Geräte", "Alle Geräte", "Kunden", "Patching", "Software", "Aktivitäten", "Berichte", "Monatsberichte", "Überblick", "Lagebild"];

let rmmTabsActive = null;
let rmmTabsObserver = null;
function ensureRmmTabs() {
  if (rmmTabsActive === null || !window.location.hash.startsWith("#/rmm")) return;
  // Ohne RMM-Recht gibt es keinen Kopf mit Reitern (die Seite sagt selbst, dass das Recht fehlt).
  if (!can("rmm.view")) return;
  const tab = RMM_DASH_TABS.find((t) => t.key === rmmTabKey(rmmTabsActive));
  if (!tab) {
    // Konfiguration: eigener Kopf und eigene Seitenleiste; nur der Pfad sagt „RMM › Konfiguration".
    rmmConfigCrumb();
    return;
  }
  if (view.querySelector(":scope > .view-header.rmm-head")) return;
  const existing = view.querySelector(":scope > .view-header");
  const rescued = [];
  let intro = "";
  let subTitle = "";
  if (existing) {
    for (const node of [...existing.querySelectorAll(":scope .cluster > *, :scope .more-menu")]) {
      if (node.closest(".more-menu") && !node.classList.contains("more-menu")) continue;
      node.remove();
      rescued.push(node);
    }
    const h1 = existing.querySelector("h1");
    const title = h1 ? h1.textContent.trim() : "";
    const p = existing.querySelector("h1 ~ p, h1 + p");
    const known = !title || RMM_KNOWN_TITLES.includes(title) || title === tab.label;
    if (p && known) intro = p.innerHTML;
    else if (!known) subTitle = `<div class="mb-3" data-embedded-title><h2 class="mt-0 mb-1">${escapeHtml(title)}</h2>${p ? `<p class="m-0 muted">${p.innerHTML}</p>` : ""}</div>`;
  }
  const html = rmmDashHeadHtml(tab, { intro }) + rmmTabsHtml(rmmTabsActive, {}) + subTitle;
  if (existing) existing.outerHTML = html;
  else view.insertAdjacentHTML("afterbegin", html);
  const head = view.querySelector(":scope > .view-header.rmm-head");
  if (head && rescued.length) head.querySelector(".page-actions").prepend(...rescued);
  // Zähler an den Reitern: eine leichte Abfrage, unabhängig von der schweren Auswertung der Karten.
  rmmTabCountsFetch().then(rmmApplyTabCounts).catch(() => {});
}

// Konfigurationsseiten: aus „RMM" wird „RMM / Konfiguration" (die Seite selbst nennt ihren Titel darunter).
function rmmConfigCrumb() {
  if (window.location.hash.split("?")[0] === "#/rmm/konfiguration") return;
  const crumb = view.querySelector(":scope > .view-header .crumb");
  if (!crumb || crumb.dataset.rmmCrumb) return;
  const links = crumb.querySelectorAll("a");
  if (links.length !== 1 || links[0].getAttribute("href") !== "#/rmm") return;
  crumb.dataset.rmmCrumb = "1";
  crumb.innerHTML = `<a href="#/rmm">RMM</a> / <a href="#/rmm/konfiguration">RMM-Einstellungen</a>`;
}

// Setzt Kopf und Reiter über jede Seite des RMM-Dashboards. route() meldet den aktiven Reiter; der
// Beobachter setzt beides auch nach einem Neuzeichnen der Seite (Alarm bestätigt, Filter geändert)
// wieder ein — so braucht keine der Ansichten eine eigene Änderung.
function withRmmTabs(active, rendering) {
  rmmTabsActive = active;
  // Seitenleiste der Globalen RMM-Einstellungen (rmm-admin-ui.js) nur, wenn withRmmAdmin sie gleich wieder setzt.
  if (typeof rmmAdminActive !== "undefined") rmmAdminActive = null;
  if (!rmmTabsObserver) {
    rmmTabsObserver = new MutationObserver(ensureRmmTabs);
    rmmTabsObserver.observe(view, { childList: true });
  }
  return Promise.resolve(rendering).then((result) => { ensureRmmTabs(); return result; });
}

// --- Sperrseite ohne RMM-Recht -----------------------------------------------------------------------
// Eine Form für jede RMM-Ansicht ohne rmm.view (Abnahme Welle 2, H6): Seitenkopf mit dem Titel der Ansicht und der Leerzustand
// „Kein Zugriff" — wie Patching, Software und Aktivitäten (ovNoAccessHtml). Die Route (app.js) zeigt sie, bevor die Ansicht
// irgendetwas lädt: keine Anfrage (kein 403 in der Konsole), kein Reiter- oder Navigationsgerüst.
const RMM_VIEW_RIGHT = "RMM ansehen";
const RMM_VIEW_KEY = "rmm.view";
function rmmNoAccessHtml(title, { right = RMM_VIEW_RIGHT, key = right === RMM_VIEW_RIGHT ? RMM_VIEW_KEY : "", head = true } = {}) {
  const header = head ? `<div class="view-header"><div><h1>${escapeHtml(title)}</h1></div></div>` : "";
  return `${header}<div class="empty-state"${key ? ` data-permission="${escapeHtml(key)}"` : ""}><h2>Kein Zugriff</h2><p>${escapeHtml(title)} ist nur mit dem Recht „${escapeHtml(right)}“ sichtbar. Frag bei Bedarf einen Administrator.</p></div>`;
}
// Zeichnet die Sperrseite. Mit customerId im Kundenrahmen (withCustomerTabs setzt den Kundenkopf und die Reiter darüber).
async function rmmRenderDenied(title, customerId = null, right = RMM_VIEW_RIGHT, key = undefined) {
  if (customerId) {
    let name = "";
    try { name = (await api(`/api/customers/${encodeURIComponent(customerId)}`)).customer.name; } catch { /* der Kopf heißt dann nur nach der Ansicht */ }
    setHeaderPath(...(name ? [[name, `#/kunden/${customerId}`], title] : [title]));
  } else {
    setHeaderPath(["RMM", "#/rmm"], title);
    setShellCustomer(null);
  }
  view.innerHTML = rmmNoAccessHtml(title, { right, key });
}

// --- Karten der Gerätegesundheit -------------------------------------------------------------------

const RMM_PLURAL_DEVICES = (n) => `${n} ${n === 1 ? "Gerät" : "Geräte"}`;

// Geräte-Betriebszustand: „44 % gesund", Balken und Legende. Jede Zahl der Legende führt in die passend
// gefilterte Geräteliste. scope: "global" | "customer".
function rmmBucketCardHtml(sum, { scope = "global", customerId = null } = {}) {
  const H = window.dokuRmmHealth;
  const b = sum.buckets;
  const total = b.ok + b.warning + b.critical + b.offline;
  const refresh = `<button type="button" class="btn-icon" data-rmm-refresh title="Neu laden" aria-label="Neu laden">${rmmIcon("refresh", 16)}</button>`;
  const head = `<div class="card-head"><h2>Geräte-Betriebszustand</h2><span class="card-meta">Aktualisiert ${escapeHtml(rmmClock(sum.generatedAt))} ${refresh}</span></div>`;
  if (!total) {
    const extra = scope === "customer" && sum.devices ? ` ${RMM_PLURAL_DEVICES(sum.devices)} sind nur dokumentiert.` : "";
    return `<section class="card">${head}<p class="m-0 muted">Noch kein Gerät mit Agent.${extra}</p></section>`;
  }
  const pct = (n) => Math.round((n / total) * 100);
  const docsOnly = scope === "customer" && sum.devices > sum.agentDevices ? `, ${sum.devices - sum.agentDevices} nur dokumentiert` : "";
  const label = H.STATES.map((s) => `${s.label} ${b[s.state]}`).join(", ");
  // Nur Stufen mit Geräten: ein leerer Abschnitt würde als Streifen von 3 px stehen bleiben.
  const bar = H.STATES.filter((s) => b[s.state] > 0).map((s) => `<span class="${s.st}" data-w="${b[s.state]}"></span>`).join("");
  const legend = H.STATES.map((s) => {
    const href = H.hrefFor(scope, s.key, { customerId });
    return `<li class="${s.st}"><a href="${href}"><span aria-hidden="true">${s.glyph}</span> ${s.label} <b>${b[s.state]}</b> (${pct(b[s.state])}&nbsp;%)</a></li>`;
  }).join("");
  return `<section class="card">${head}
    <p class="health-figure m-0">${pct(b.ok)}&nbsp;% gesund <span class="muted text-xs fw-normal">· ${total} ${total === 1 ? "Gerät" : "Geräte"} mit Agent${docsOnly}</span></p>
    <div class="health-bar" role="img" aria-label="${escapeHtml(label)}">${bar}</div>
    <ul class="health-legend">${legend}</ul>
  </section>`;
}

// Gerätegesundheit: Gruppen Fehlerhaft · Erfordert Aufmerksamkeit · Routine · Bestand; jede Zeile ein Link.
// extra: { checks, groups } (nur global) und customersWith[key] = { count, first } für Zeilen, die auf die
// Kundenliste führen.
function rmmProblemCardHtml(sum, { scope = "global", customerId = null, extra = {} } = {}) {
  const H = window.dokuRmmHealth;
  const rows = H.rowsFor(scope, sum.available);
  const valueOf = (r) => (r.kind === "config" ? extra[r.key] : sum.values[r.key]);
  // Die Einheit dort, wo die Zahl nicht die Zeilen der Liste zählt (Katalog: noteFor) — nichts wirkt widersprüchlich (Abnahme N3).
  const hintOf = (r, n, cw) => H.noteFor(scope, r.key, { n, devices: sum.counts[r.key] || 0, agents: sum.agents, customerCount: cw.count });
  const body = H.GROUPS.map((g) => {
    const list = rows.filter((r) => r.group === g.key && valueOf(r) != null);
    if (!list.length) return "";
    return `<h3 class="problem-group">${g.glyph} ${g.title}</h3>${list.map((r) => {
      const n = Number(valueOf(r)) || 0;
      const cw = (extra.customersWith && extra.customersWith[r.key]) || {};
      const href = H.hrefFor(scope, r.key, { customerId, can, customerCount: cw.count, firstCustomerId: cw.first });
      const cls = n === 0 ? "is-zero" : g.st;
      const hint = hintOf(r, n, cw);
      return `<a class="problem-row ${cls}" href="${href}"><span class="problem-glyph" aria-hidden="true">${n === 0 ? "·" : g.glyph}</span>${escapeHtml(r.label)}${hint ? ` <span class="muted text-xs">${escapeHtml(hint)}</span>` : ""}<span class="problem-count">${n}</span></a>`;
    }).join("")}`;
  }).join("");
  return `<section class="card"><div class="card-head"><h2>Gerätegesundheit</h2></div><div class="problem-list">${body}</div></section>`;
}

// Ausgeführte Aktionen (letzte 7 Tage): jede Zahl führt in die passende Liste (Patching, Aktivitäten).
function rmmActionsCardHtml(a, { scope = "global", customerId = null } = {}) {
  if (!a) return "";
  const base = scope === "customer" && customerId ? `#/kunden/${customerId}` : "#/rmm";
  const seg = (tab) => `${base}/${tab}`;
  const rows = [
    ["Windows-Updates installiert", a.windowsUpdates, `${seg("patching")}?status=installed&days=${a.days || 7}`],
    ["Software-Updates", a.softwareUpdates, `${seg("aktivitaeten")}?kind=swupdates&days=${a.days || 7}`],
    ["Skripte und Jobs", a.scriptsAndJobs, `${seg("aktivitaeten")}?kind=scripts&days=${a.days || 7}`],
    ["Fernsteuerungen", a.remoteSessions, `${seg("aktivitaeten")}?kind=remote&days=${a.days || 7}`],
    ["Neustarts", a.reboots, `${seg("aktivitaeten")}?kind=reboots&days=${a.days || 7}`],
  ];
  // Beim Kunden heißt der Reiter Software; im Dashboard „programme" — die Aktivitäten-Reiter sind gleich.
  return `<section class="card"><div class="card-head"><h2>Ausgeführte Aktionen</h2><span class="card-meta">letzte ${a.days || 7} Tage</span></div>
    <dl class="kv-list is-spread">${rows.map(([label, n, href]) => `<dt>${escapeHtml(label)}</dt><dd class="num"><a href="${href}">${Number(n) || 0}</a></dd>`).join("")}</dl>
  </section>`;
}

// Kunden mit einer Zahl über 0 je Kundenzeile (für Zeilen, die auf die Kundenliste führen).
function rmmCustomersWith(sum) {
  const H = window.dokuRmmHealth;
  const out = {};
  for (const key of H.CUSTOMER_FILTERS) {
    const list = (sum.customers || []).filter((c) => (c.values[key] || 0) > 0);
    out[key] = { count: list.length, first: list[0] ? list[0].id : null };
  }
  return out;
}

// Zähler ✕ / ! / ○ einer Kundenzeile als Links auf die gefilterte Geräteliste des Kunden.
function rmmCountLinksHtml(c) {
  const H = window.dokuRmmHealth;
  const b = c.buckets;
  // Die Vorlesehilfe nennt Zahl und Gerät im richtigen Numerus („1 Gerät kritisch", „8 Geräte offline").
  const link = (n, cls, glyph, key, tail) => (n
    ? `<a class="${cls}" href="${H.hrefFor("customer", key, { customerId: c.id })}"><span aria-hidden="true">${glyph}</span> ${n}<span class="sr-only"> ${n === 1 ? "Gerät" : "Geräte"} ${tail}</span></a>` : "");
  const parts = [link(b.critical, "status-fail", "✕", "kritisch", "kritisch"), link(b.warning, "status-warn", "!", "aufmerksamkeit", "mit Warnung"), link(b.offline, "status-unknown", "○", "offline", "offline")].filter(Boolean);
  if (parts.length) return parts.join("");
  return c.agentDevices ? `<span class="status-ok"><span aria-hidden="true">✓</span><span class="sr-only"> alle Geräte in Ordnung</span></span>` : "";
}
const rmmCustomerStripe = (c) => (c.buckets.critical ? "st-crit" : c.buckets.warning ? "st-warn" : c.buckets.offline ? "st-off" : c.agentDevices ? "st-ok" : "st-none");
