const view = document.getElementById("view");
let me = { name: "", email: "", isAdmin: false, permissions: [], permsLocked: false };
// Rechte aus den Rollen (Einstellungen → Rollen). Der Server prüft selbst; hier nur ausblenden.
const can = (key) => !!window.stackPerms && window.stackPerms.can(key);

// Eine einzige, von Anfang an vorhandene Live-Region fuer Fehlermeldungen: Screenreader lesen
// Textaenderungen darin vor, egal in welchem Dialog oder Bereich der sichtbare Fehlertext steht.
// Sichtbar bleibt der Fehler weiterhin an Ort und Stelle; hier wird er nur zusaetzlich angesagt.
const liveRegion = document.createElement("div");
liveRegion.id = "live-errors";
liveRegion.className = "sr-only";
liveRegion.setAttribute("aria-live", "polite");
liveRegion.setAttribute("aria-atomic", "true");
document.body.appendChild(liveRegion);
function announceError(message) {
  // Erst leeren, damit auch dieselbe Meldung ein zweites Mal angesagt wird.
  liveRegion.textContent = "";
  setTimeout(() => { liveRegion.textContent = `Fehler: ${message}`; }, 50);
}

// Zweite Live-Region, ausschließlich für Zustandswechsel der Übersicht (neuer Alarm, Alarm weg,
// Quittierung). Bewusst getrennt von den Fehlern und bewusst NICHT bei jedem Neuzeichnen: eine
// Ansage, die sich alle 30 Sekunden wiederholt, obwohl sich nichts geändert hat, macht die Seite
// für Screenreader unbenutzbar. Deshalb vergleicht renderOverview() eine Signatur.
const statusRegion = document.createElement("div");
statusRegion.id = "live-status";
statusRegion.className = "sr-only";
statusRegion.setAttribute("aria-live", "polite");
statusRegion.setAttribute("aria-atomic", "true");
document.body.appendChild(statusRegion);
function announceStatus(message) {
  statusRegion.textContent = "";
  setTimeout(() => { statusRegion.textContent = message; }, 50);
}
let customersCache = [];

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Die Formularfelder setzen Fremddaten aber in `value="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const PLUS_ICON = stackIcon("plus", 16);
const MORE_ICON = stackIcon("more", 16);

// Mehr-Menü (shared/more-menu.js) für Seltenes; Gefährliches steht zuletzt und rot. `items` sind fertige
// menuItemHtml()-Zeilen; ohne Einträge gibt es auch keinen Knopf.
function menuItemHtml(label, attrs = "", { danger = false } = {}) {
  return `<button type="button" class="menu-item${danger ? " is-danger" : ""}" role="menuitem" ${attrs}>${escapeHtml(label)}</button>`;
}
function moreMenuHtml(items, id, label = "Weitere Aktionen", { btnClass = "btn btn-ghost", text = "Mehr" } = {}) {
  const list = items.filter(Boolean);
  if (list.length === 0) return "";
  return `<div class="more-menu">
    <button type="button" class="${btnClass}" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${escapeHtml(id)}" aria-label="${escapeHtml(label)}">${MORE_ICON} ${escapeHtml(text)}</button>
    <div class="menu more-menu-list" id="${escapeHtml(id)}" role="menu" aria-label="${escapeHtml(label)}" hidden>${list.join("")}</div>
  </div>`;
}


// Primäraktion im Kopf je aktivem Reiter (Monitor/Heartbeat/Alarmregel anlegen) -- Bauregel: SVG-
// Plus + "<Objekt> anlegen", rechts im .view-header, statt "+ X" in der Werkzeugleiste darunter.
function setHeaderAction(action, secondary) {
  const el = document.getElementById("view-head-actions");
  if (!el) return;
  if (!action) {
    el.innerHTML = "";
    return;
  }
  // Ein Hauptknopf je Ansicht; ein zweiter Knopf im Kopf ist ein Sekundärknopf (Wartung & Störungen).
  el.innerHTML = `<button type="button" class="btn btn-primary" id="hdr-new-btn" data-shortcut="new">${PLUS_ICON} ${escapeHtml(action.label)}</button>${secondary ? `<button type="button" class="btn btn-secondary" id="hdr-second-btn">${escapeHtml(secondary.label)}</button>` : ""}`;
  document.getElementById("hdr-new-btn").addEventListener("click", action.onClick);
  if (secondary) document.getElementById("hdr-second-btn").addEventListener("click", secondary.onClick);
}

function fmtDate(ts) {
  // Bug 2026-09-28: toLocaleString() ohne Optionen liefert ein nicht genulltes Datum
  // ("28.9.2026, 00:19:27") -- die Sekunden bleiben, weil diese Zeitstempel Prüf-/
  // Monitoring-Protokolle sind (Glossar).
  return window.stackFormat.dateTimeSeconds(ts);
}
function fmtPct(v) {
  // Bug 2026-09-28: toFixed() kennt kein deutsches Komma ("100.0 %").
  return window.stackFormat.percent(v);
}

async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, {
      method: opts?.method || "GET",
      headers: opts?.body ? { "content-type": "application/json" } : undefined,
      body: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    throw new Error(friendlyFetchError(e));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

// Maskiertes Feld mit Aufdecken + Kopieren — das Muster für alles Geheime (Heartbeat-, Webhook-Adressen) im Stack:
// Aufdecken und Kopieren kommen aus shared/copy.js (stackReveal: aria-pressed, Wieder-Maskieren nach 30 s;
// stackCopy: Häkchen + „Kopiert“, Ansage). `label` ist keine Kür: das Feld hat keine sichtbare Beschriftung
// (es steht in einer Tabellenzelle oder unter einer Überschrift), ohne Namen liest ein Screenreader nur
// „Eingabefeld“ vor.
function maskedFieldHtml(id, value, label = "Verborgener Wert") {
  return `<div class="input-with-actions">
    <input id="${id}" type="password" class="mono" readonly aria-label="${escapeHtml(label)}" value="${escapeHtml(value || "")}">
    <button type="button" class="btn-icon reveal-btn" data-target="${id}" aria-label="${escapeHtml(label)} anzeigen" title="Anzeigen">${stackIcon("eye", 14)}</button>
    <button type="button" class="btn-icon copy-btn" data-target="${id}" aria-label="${escapeHtml(label)} kopieren" title="Kopieren">${stackIcon("copy", 14)}</button>
  </div>`;
}
function wireMaskedFields(scopeEl) {
  scopeEl.querySelectorAll(".reveal-btn").forEach((btn) => {
    stackReveal(btn, document.getElementById(btn.dataset.target));
  });
  scopeEl.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", () => stackCopy(btn, () => document.getElementById(btn.dataset.target).value || ""));
  });
}

const STATE_LABELS = { up: "Betriebsbereit", down: "Gestört", flapping: "Instabil", unknown: "Unbekannt", paused: "Pausiert" };
const STATE_BADGE = { up: "st-ok", down: "st-crit", flapping: "st-warn", unknown: "", paused: "" };
// Zeichen vor dem Wort: der Zustand darf nie allein an der Farbe hängen (Bauregel „Status nie nur
// per Farbe"). ✓ / ✕ / ! / – sind Schriftzeichen, keine Emojis, und werden vom Screenreader
// übersprungen (aria-hidden) — der liest das Wort daneben.
const STATE_SIGN = { up: "✓", down: "✕", flapping: "!", unknown: "–", paused: "–" };
const SEVERITY_SIGN = { critical: "✕", warning: "!", info: "i" };
// „Kritisch" statt „Störung": derselbe Schweregrad trägt hier sowohl einen Ausfall als auch ein
// Zertifikat, das in zwei Tagen abläuft — „Störung" wäre für das zweite schlicht falsch.
const SEVERITY_WORDS = { critical: "Kritisch", warning: "Warnung", info: "Hinweis" };
const SEVERITY_BADGE = { critical: "st-crit", warning: "st-warn", info: "badge-info" };
function signed(sign, word, badgeClass) {
  return `<span class="badge ${badgeClass || ""}"><span aria-hidden="true">${sign}</span> ${escapeHtml(word)}</span>`;
}
// „ok ist leise“ (Playbook 5/7d): ein gesunder Zustand ist gedämpfter Text ohne Pille. Pille und Farbe bleiben den
// Abweichungen vorbehalten; das Zeichen bleibt, damit „ok“ nicht an der Farbe hängt.
function okText(word = "ok") {
  return `<span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> ${escapeHtml(word)}</span>`;
}
function stateBadge(state) {
  if (state === "up") return okText();
  return signed(STATE_SIGN[state] || "–", STATE_LABELS[state] || state, STATE_BADGE[state]);
}
// Ein Heartbeat vor seinem ersten Signal gilt für den Alarmablauf als „up“ (lib/heartbeat.js: gestört erst nach
// Intervall plus Kulanz), ist aber nicht „ok“: er hat noch nie etwas gemeldet. Die Oberfläche sagt das ehrlich.
const AWAITING_FIRST_SIGNAL = "wartet auf das erste Signal";
function awaitingFirstSignal(m) {
  return m.kind === "heartbeat" && m.active !== false && m.active !== 0 && m.state.state === "up" && String(m.state.lastDetail || "").startsWith(AWAITING_FIRST_SIGNAL);
}
// Ein pausierter Monitor zeigt „Pausiert“ statt seines letzten Zustands (sonst bleibt ein grüner Haken ohne laufende Prüfung).
function monitorStateBadge(m) {
  if (m.active === false || m.active === 0) return stateBadge("paused");
  if (awaitingFirstSignal(m)) return signed("–", "wartet auf erstes Signal", "");
  // Ein Zustand je Monitor: bei „up“ mit Warnung steht „Warnung“, nicht „ok“ und „Warnung“ zugleich.
  if (m.state.state === "up" && m.state.lastMeta?.warn) return signed("!", "Warnung", "st-warn");
  return stateBadge(m.state.state);
}
function severityBadge(severity) {
  return signed(SEVERITY_SIGN[severity] || "–", SEVERITY_WORDS[severity] || severity, SEVERITY_BADGE[severity]);
}

const KIND_LABELS = {
  internal: "Stack-Dienst",
  http: "HTTP(S)",
  tcp: "TCP-Port",
  ping: "Ping",
  dns: "DNS",
  tls: "TLS-Zertifikat",
  blacklist: "Blacklist (DNSBL)",
  domain: "Domain-Ablauf",
  emailsec: "E-Mail-Sicherheit",
  dnsdrift: "DNS-Änderung",
  smtp: "Mailserver (SMTP)",
  dmarc: "DMARC-Berichte",
  heartbeat: "Heartbeat",
};
// Reihenfolge im Typ-Auswahlfeld: erst die Erreichbarkeitsprüfungen, dann die Domain-/Mail-Themen.
const SELECTABLE_KINDS = ["http", "tcp", "ping", "dns", "tls", "blacklist", "domain", "emailsec", "dnsdrift", "smtp", "dmarc"];
const DRIFT_TYPES = ["A", "AAAA", "MX", "NS", "CNAME", "TXT", "SPF", "DMARC", "CAA"];
const DEFAULT_DRIFT_TYPES = ["A", "MX", "NS", "SPF", "DMARC"];

// Grenzen und Standardwerte je Art kommen vom Server (lib/kinds.js) — hier nur ein Fallback, damit
// das Formular auch dann benutzbar bleibt, wenn /api/kinds einmal nicht antwortet.
let kindIntervals = {};
function intervalBounds(kind) {
  return kindIntervals[kind] || { min: 60, max: 3600, default: 300 };
}
async function loadKindIntervals() {
  if (Object.keys(kindIntervals).length > 0) return kindIntervals;
  try {
    const data = await api("/api/kinds");
    kindIntervals = data.intervals || {};
  } catch {
    kindIntervals = {};
  }
  return kindIntervals;
}
// Minuten, weil das Intervallfeld in Minuten rechnet.
function fmtMinutes(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 Minute" : `${minutes} Minuten`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return hours === 1 ? "1 Stunde" : `${String(hours).replace(".", ",")} Stunden`;
}

async function loadCustomers() {
  const data = await api("/api/customers");
  customersCache = data.customers;
  return customersCache;
}
// Kunden kommen jetzt aus dem zentralen Kundenstamm (Cache in der lokalen customers-Tabelle) —
// Nummer vor dem Namen in jeder Liste, wie im Kundenstamm selbst.
function customerLabel(c) {
  return `${c.number ? c.number + " – " : ""}${c.name}`;
}
function customerName(id) {
  const c = customersCache.find((c) => c.id === id);
  if (!c) return null;
  return customerLabel(c) + (c.active ? "" : " (im Papierkorb)");
}
// Inaktive Kunden bleiben an bestehenden Datensätzen sichtbar (customerName oben), aber in jedem
// Auswahlfeld ausgeblendet — ein neuer Monitor/Wartungsfenster/etc. soll keinem deaktivierten
// Kunden mehr zugeordnet werden können.
function customerOptionsHtml(selected) {
  return (
    `<option value="">— kein Kunde —</option>` +
    customersCache
      .filter((c) => c.active)
      .map((c) => `<option value="${c.id}" ${selected === c.id ? "selected" : ""}>${escapeHtml(customerLabel(c))}</option>`)
      .join("")
  );
}
// Link in den Kundenstamm — nur wenn der Kunde dort schon übernommen wurde (central_id gesetzt).
function customersAppLink(centralId) {
  if (!centralId || !(window.stack && window.stack.url)) return "";
  return `${window.stack.url("customers")}/#/kunden/${centralId}`;
}

// --- Sparkline (inline SVG, no chart library) -------------------------------------------------
function sparklineSvg(points, width = 240, height = 40) {
  if (!points || points.length < 2) return `<span class="muted">Noch keine Daten</span>`;
  const step = width / (points.length - 1);
  const coords = points.map((p, i) => {
    const x = i * step;
    const y = p.up ? height - 8 : 8;
    return `${x.toFixed(1)},${y}`;
  });
  const path = "M " + coords.join(" L ");
  const dots = points
    .map((p, i) => {
      const x = i * step;
      const y = p.up ? height - 8 : 8;
      return p.up ? "" : `<circle cx="${x.toFixed(1)}" cy="${y}" r="2" fill="var(--danger)"></circle>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Verlauf der letzten Prüfungen">
    <path d="${path}" fill="none" stroke="var(--accent-solid)" stroke-width="1.5" stroke-linejoin="round"></path>${dots}
  </svg>`;
}

// --- Tabs ---------------------------------------------------------------------------------------
const TABS = ["overview", "monitors", "heartbeats", "alerts", "maintenance", "public", "reports"];
// Reiter, deren Daten ein eigenes Recht brauchen (lib/permissions.js): ohne das Recht antwortet der
// Server 403 — der Reiter wird deshalb gar nicht erst angeboten (Durchklick 2026-09-30, F8).
const TAB_PERMS = { alerts: "status.alarmregeln", public: "status.statusseiten" };
function tabAllowed(tab) {
  const key = TAB_PERMS[tab];
  return !key || can(key);
}
function hideForbiddenTabs() {
  for (const tab of Object.keys(TAB_PERMS)) if (!tabAllowed(tab)) document.getElementById(`tab-${tab}`)?.remove();
}
let activeTab = "overview";
// Vertrag 2.5: nur bei tatsächlichem Kundenwechsel auf „Monitore“ springen -- das initiale
// stack:customer-Ereignis der Shell beim Laden (ohne Kundenwahl) darf die Übersicht nicht mehr
// verdrängen (Bug 2026-09-28: #/overview ließ sich nie öffnen).
let lastStackCustomerId = undefined;
// Das erste je empfangene Ereignis stellt nur den beim Laden schon gewählten Kunden wieder her
// (egal ob per Cache-Restaurierung oder per Deep-Link) -- erst ab dem zweiten zählt ein Wechsel.
let sawFirstStackCustomerEvent = false;

// The top-level tab bar lives in index.html and is wired once at boot (unlike each render()'s
// tab bars further down, which rebuild their own markup from scratch every time and so get fresh
// aria-selected/active state for free). wireTablist only adds keyboard/click behavior — it never
// touches aria-selected, the .active class or tabIndex itself (see shared/tablist.js) — so a
// static bar like this one has to update those by hand on every activation, or the underline
// would freeze on whichever tab was current at page load.
let syncTabAttrs = () => {};
function wireTabs() {
  const tablist = document.querySelector('[role="tablist"]');
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
  syncTabAttrs = () => {
    tabs.forEach((btn) => {
      const selected = btn.dataset.tab === activeTab;
      btn.setAttribute("aria-selected", String(selected));
      btn.classList.toggle("active", selected);
      btn.tabIndex = selected ? 0 : -1;
    });
  };
  syncTabAttrs();
  wireTablist(tablist, (tab) => {
    setActiveTab(tab.dataset.tab);
    document.getElementById(tab.id)?.focus();
  });
}

// Reiterwechsel aus dem Code heraus (Alarmkarte „Zu den Störungsmeldungen", Deep-Link, Kunden-
// wechsel der Shell) — muss dieselben ARIA-Attribute mitziehen wie ein Klick.
function setActiveTab(tab, { fromHash = false } = {}) {
  if (!TABS.includes(tab) || !tabAllowed(tab)) return;
  activeTab = tab;
  // Jeder Reiter hat eine eigene Adresse (#/alerts, #/maintenance, …): direkt aufrufbar, und die
  // Zurück-Taste führt zum vorigen Reiter. pushState löst kein hashchange aus; kommt der Wechsel
  // selbst aus einem hashchange (Zurück-Taste), stimmt der Pfad schon und es wird nichts geschoben.
  // Aus einem hashchange/popstate (Zurück, leerer Hash = Übersicht) nur ersetzen: pushState würde den
  // Vorwärts-Verlauf abschneiden und einen Zusatzeintrag anlegen.
  if (deepLinkParams().path !== tab) history[fromHash ? "replaceState" : "pushState"](null, "", `#/${tab}`);
  syncTabAttrs();
  render();
}

// Ein waagerecht schiebbarer Bereich muss per Tastatur erreichbar sein und einen Namen haben —
// sonst kommt niemand ohne Maus an die rechten Spalten (axe: „scrollable-region-focusable").
// Einmal zentral nach jedem Zeichnen, statt an zwanzig Aufrufstellen.
function wireTableRegions(scopeEl) {
  scopeEl.querySelectorAll(".table-wrap").forEach((wrap) => {
    const table = wrap.querySelector("table");
    if (!table || wrap.hasAttribute("tabindex")) return;
    const caption = table.querySelector("caption");
    wrap.setAttribute("tabindex", "0");
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", caption ? caption.textContent.trim() : "Tabelle");
  });
}

async function render() {
  view.innerHTML = `<div class="stack"><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  setHeaderAction(null); // je Reiter neu gesetzt (renderMonitors/renderHeartbeats/renderAlerts); sonst leer.
  // Titel je Reiter: „Heartbeats · Monitoring · Marke“ statt überall „Monitoring“ (shared/app-shell.js liest data-view-title).
  const headTitle = document.querySelector("#view-head h1");
  const tabLabel = document.getElementById(`tab-${activeTab}`)?.textContent.trim();
  if (headTitle && tabLabel) {
    headTitle.setAttribute("data-view-title", tabLabel);
    if (window.stackShell && typeof window.stackShell.updateViewTitle === "function") window.stackShell.updateViewTitle();
  }
  try {
    if (activeTab === "overview") await renderOverview();
    else if (activeTab === "monitors") await renderMonitors();
    else if (activeTab === "heartbeats") await renderHeartbeats();
    else if (activeTab === "alerts") await renderAlerts();
    else if (activeTab === "maintenance") await renderMaintenance();
    else if (activeTab === "public") await renderPublicPages();
    else if (activeTab === "reports") await renderReports();
  } catch (err) {
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    announceError(`Ansicht konnte nicht geladen werden: ${err.message}`);
  }
  wireTableRegions(view);
}

// --- Übersicht -----------------------------------------------------------------------------------
// Reihenfolge nach UX-Konzept Abschnitt 7: erst was jetzt weh tut (Alarmkarten), dann wen es
// trifft (Kunden), dann Backup/Heartbeat, dann Fristen, dann das Gesunde zusammengefasst, zuletzt
// die Details. Die Daten kommen aus /api/attention (dieselbe Bewertung wie der Fan-out an die
// Operations Console) — die Übersicht erfindet keine eigene Alarmlogik mehr.

function fmtAge(ts) {
  if (!ts) return "unbekannt";
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return "gerade eben";
  if (min < 60) return `seit ${min} Min.`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `seit ${hours} Std.`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "seit 1 Tag" : `seit ${days} Tagen`;
}

// „Ticket anlegen" ist ein Deep-Link ins Service-Desk-Modul mit vorbelegtem Formular — status
// legt selbst kein Ticket an. Parameterschreibweise ist mit dem Tickets-Modul vereinbart
// (docs/superpowers/plans/2026-09-22-auftrag-umsetzung-status.md, Punkt 4).
function ticketDraftUrl(alert) {
  if (!(window.stack && typeof window.stack.url === "function")) return null;
  // Ohne das Recht „Tickets anlegen" (Rollen) gäbe es im Service Desk nur einen Fehler: kein Knopf.
  if (!can("tickets.anlegen")) return null;
  const params = new URLSearchParams();
  if (alert.customer && alert.customer.id) params.set("customer", alert.customer.id);
  params.set("title", alert.label);
  params.set("source", "monitoring");
  return `${window.stack.url("tickets")}/#/new?${params.toString()}`;
}

function factRowHtml(label, valueHtml) {
  return `<div><dt>${escapeHtml(label)}</dt><dd>${valueHtml}</dd></div>`;
}

function alertCardHtml(alert) {
  const facts = [
    factRowHtml("Alter", `${escapeHtml(fmtAge(alert.since))}${alert.since ? ` <span class="muted">(${escapeHtml(fmtDate(alert.since))})</span>` : ""}`),
    factRowHtml("Letzte erfolgreiche Prüfung", alert.lastOkAt ? escapeHtml(fmtDate(alert.lastOkAt)) : `<span class="muted">nicht bekannt</span>`),
    factRowHtml("Kunde", alert.customer ? customerNameHtml(alert.customer) : `<span class="muted">stackintern</span>`),
  ];
  // Abhängigkeit nur, wenn der Monitor sie wirklich gepflegt hat — nichts erfinden.
  if (alert.dependsOn) facts.push(factRowHtml("Abhängig von", escapeHtml(alert.dependsOn.name || "?")));
  facts.push(factRowHtml("Wartungsfenster", alert.maintenanceActive ? `${signed("!", "aktiv", "badge-info")}` : `<span class="muted">keins aktiv</span>`));
  // Angezeigt wird immer der Anzeigename; der Username daneben ist das, wonach die Console
  // „Meine Arbeit" filtert, und gehört nicht in die Oberfläche.
  facts.push(factRowHtml("Zuständig", alert.ownerName ? escapeHtml(alert.ownerName) : `<span class="muted">nicht zugewiesen</span>`));
  if (alert.ack) {
    facts.push(
      factRowHtml(
        "Quittiert",
        `${escapeHtml(alert.ack.byName || alert.ack.by)} <span class="muted">${escapeHtml(fmtDate(alert.ack.at))}${alert.ack.until ? ` · bis ${fmtDate(alert.ack.until)}` : ""}</span>${alert.ack.note ? `<br><span class="muted">${escapeHtml(alert.ack.note)}</span>` : ""}`
      )
    );
  }
  if (alert.escalatedAt) facts.push(factRowHtml("Eskaliert", `${escapeHtml(alert.escalatedTo || "—")} <span class="muted">${escapeHtml(fmtDate(alert.escalatedAt))}</span>`));
  if (alert.ticketRef) facts.push(factRowHtml("Ticket", ticketRefHtml(alert.ticketRef, alert.ticketUrl)));

  // Je Karte höchstens: Quittieren (Hauptsache), „Monitor öffnen“ und ein Mehr-Menü mit dem Seltenen.
  const ticketUrl = ticketDraftUrl(alert);
  const mayAck = can("status.quittieren");
  const mine = !!(alert.owner && alert.owner === me.username);
  const moreItems = [];
  if (mayAck) moreItems.push(menuItemHtml(mine ? "Zuständigkeit abgeben" : "Übernehmen", `data-alert-action="${mine ? "unassign" : "assign"}" data-monitor="${alert.monitorId}"`));
  if (mayAck) moreItems.push(menuItemHtml("Eskalieren", `data-alert-action="escalate" data-monitor="${alert.monitorId}"`));
  if (ticketUrl) moreItems.push(`<a class="menu-item" role="menuitem" href="${escapeHtml(ticketUrl)}" target="_blank" rel="noopener">Ticket anlegen</a>`);
  const actions = alert.monitorId
    ? `<div class="actions">
        ${mayAck ? (alert.ack
          ? `<button type="button" class="btn btn-secondary" data-alert-action="unack" data-monitor="${alert.monitorId}">Quittierung aufheben</button>`
          : `<button type="button" class="btn btn-secondary" data-alert-action="ack" data-monitor="${alert.monitorId}">Quittieren</button>`) : ""}
        <button type="button" class="btn btn-ghost" data-alert-action="open" data-monitor="${alert.monitorId}">Monitor öffnen</button>
        ${moreMenuHtml(moreItems, `alert-more-${alert.monitorId}`, `Weitere Aktionen zu „${alert.label}“`)}
      </div>`
    : `<div class="actions"><button type="button" class="btn btn-secondary" data-alert-action="incidents">Zu den Störungsmeldungen</button></div>`;

  const others = alert.others && alert.others.length
    ? `<p class="alert-others">${alert.others.length === 1 ? "1 weiterer Alarm" : `${alert.others.length} weitere Alarme`} mit gleicher Ursache: ${alert.others.map((o) => escapeHtml(o.customer && o.customer.name ? `${o.label} (${o.customer.name})` : o.label)).join(", ")}</p>`
    : "";

  // Zeichen UND Wort, nicht nur eine andere Farbe (Bauregel 20/status.md): eine Folgestörung ist
  // ein echter Ausfall, nur ohne eigenen Alarm — das macht dieses Abzeichen sichtbar, ohne die
  // Karte als weniger ernst wirken zu lassen als sie ist.
  const consequenceBadge = alert.isConsequence && alert.causedBy ? ` ${signed("↳", `Folge von „${alert.causedBy.name}“`, "badge-info")}` : "";
  return `<article class="alert-card alert-${escapeHtml(alert.severity)}">
    <h3>${severityBadge(alert.severity)} ${escapeHtml(alert.label)}${consequenceBadge}</h3>
    <p class="alert-problem">${escapeHtml(alert.problem)}</p>
    <dl class="facts">${facts.join("")}</dl>
    ${others}
    ${actions}
  </article>`;
}

// Signatur aller Alarme — nur wenn sie sich ändert, sagt die Live-Region etwas an.
let lastAlertSignature = null;
function announceAlertChange(groups) {
  const signature = groups.map((g) => `${g.id}:${g.severity}:${g.ack ? "ack" : ""}`).sort().join("|");
  if (lastAlertSignature !== null && signature !== lastAlertSignature) {
    const critical = groups.filter((g) => g.severity === "critical").length;
    const warning = groups.filter((g) => g.severity === "warning").length;
    announceStatus(groups.length === 0 ? "Keine offenen Befunde mehr." : `Lage geändert: ${critical} Störungen, ${warning} Warnungen.`);
  }
  lastAlertSignature = signature;
}

async function renderOverview() {
  await loadCustomers(); // Kundennamen für Heartbeat-Tabelle und Alarmkarten
  const [attention, monData, extra] = await Promise.all([api("/api/attention"), api("/api/monitors"), api("/api/stack-extra")]);
  const groups = attention.groups || [];
  const monitors = monData.monitors;
  const internal = monitors.filter((m) => m.kind === "internal");
  const heartbeats = monitors.filter((m) => m.kind === "heartbeat");
  // „Bald ablaufend zuerst": ohne Restlaufzeit ans Ende, sonst wandert ein Monitor ohne
  // Prüfergebnis vor das Zertifikat, das in zwei Tagen abläuft.
  const expiring = monitors
    .filter((m) => m.kind === "tls" || m.kind === "domain")
    .map((m) => ({ m, days: typeof m.state.lastMeta?.daysRemaining === "number" ? m.state.lastMeta.daysRemaining : null }))
    .sort((a, b) => (a.days == null ? Infinity : a.days) - (b.days == null ? Infinity : b.days));

  const alerted = new Set();
  for (const g of groups) {
    if (g.monitorId) alerted.add(g.monitorId);
    for (const o of g.others || []) if (o.monitorId) alerted.add(o.monitorId);
  }
  const healthy = monitors.filter((m) => m.active && !alerted.has(m.id));

  // Betroffene Kunden: jeder Alarm mit Kundenbezug, gezählt je Kunde (auch die in „n weitere"
  // zusammengefassten — sonst zählt eine Gruppierung Kunden weg).
  const byCustomer = new Map();
  for (const g of groups) {
    for (const alert of [g, ...(g.others || [])]) {
      if (!alert.customer) continue;
      const key = alert.customer.localId;
      if (!byCustomer.has(key)) byCustomer.set(key, { customer: alert.customer, critical: 0, warning: 0, info: 0, labels: [] });
      const entry = byCustomer.get(key);
      entry[alert.severity] = (entry[alert.severity] || 0) + 1;
      entry.labels.push(alert.label);
    }
  }

  const disk = extra.disk;
  const diskHigh = !!disk && disk.usedPercent >= 75;
  const diskHtml = disk
    ? `<div><dt>Festplatte (Host)</dt><dd class="${disk.usedPercent >= 90 ? "st-text st-crit" : disk.usedPercent >= 75 ? "st-text st-warn" : ""}">${disk.usedPercent >= 90 ? '<span aria-hidden="true">✕</span> ' : disk.usedPercent >= 75 ? '<span aria-hidden="true">!</span> ' : ""}${fmtPct(disk.usedPercent)} belegt (${(disk.usedBytes / 1e9).toFixed(0)} / ${(disk.totalBytes / 1e9).toFixed(0)} GB)</dd></div>`
    : `<div><dt>Festplatte (Host)</dt><dd class="is-empty">nicht verfügbar (kein Host-Mount konfiguriert)</dd></div>`;

  const criticalCount = groups.filter((g) => g.severity === "critical").length;
  const warningCount = groups.filter((g) => g.severity === "warning").length;

  // Signalgeber: nur was vom Normalfall abweicht (gestört, pausiert, noch ohne erstes Signal) bekommt eine Zeile.
  // Zählung wie im Reiter „Heartbeats“: die der Kunden dort bearbeitbar, die stackinternen nur lesbar.
  const hbOwn = heartbeats.filter((m) => !m.locked).length;
  const hbStack = heartbeats.length - hbOwn;
  const hbShown = heartbeats.filter((m) => !m.active || m.state.state !== "up" || awaitingFirstSignal(m));
  const hbQuiet = heartbeats.length - hbShown.length;
  const hbScope = hbStack ? `${hbOwn} von Kunden · ${hbStack} stackintern (im Reiter „Heartbeats“ nur lesbar)` : `${hbOwn} von Kunden`;

  // Zertifikate und Domains: Zeile nur mit Befund oder unter 30 Tagen Restlaufzeit; der Rest ist eine ruhige Zeile.
  const EXPIRY_SOON_DAYS = 30;
  const expiryShown = expiring.filter(({ m, days }) => !m.active || m.state.state !== "up" || m.state.lastMeta?.warn || days == null || days < EXPIRY_SOON_DAYS);
  const expiryQuiet = expiring.filter((e) => !expiryShown.includes(e));
  const nextQuiet = expiryQuiet.find((e) => e.days != null);

  // Stack-Dienste samt Verfügbarkeit in EINER dichten Tabelle; Werte unter 99,9 % fallen auf, der Rest ist ruhig.
  // Verglichen wird der angezeigte Wert (eine Nachkommastelle): „99,9 %“ gilt nie als Warnung unter der Schwelle 99,9.
  const AVAIL_LOW = 99.9;
  const availIsLow = (v) => typeof v === "number" && Math.round(v * 10) / 10 < AVAIL_LOW;
  const availCell = (v) => (availIsLow(v) ? `<span class="st-text st-warn"><span aria-hidden="true">!</span> ${fmtPct(v)}</span>` : fmtPct(v));
  // „Ohne Befund“ heißt wirklich ohne Befund: was oben als Abweichung steht (Signalgeber ohne erstes Signal,
  // Zertifikat/Domain unter 30 Tagen), zählt und erscheint hier nicht noch einmal mit Häkchen.
  // Stack-Dienste mit Abweichung (gestört, pausiert, gemeldet) stehen als eigene Gruppe bei den Abweichungen,
  // unter „Ohne Befund“ nur, was gesund ist.
  // Ein Stack-Dienst mit Verfügbarkeit unter der Schwelle gehört zu den Abweichungen, nicht unter „Ohne Befund“.
  const availLow = (m) => [m.availability.h24, m.availability.d7, m.availability.d30].some(availIsLow);
  const internalBad = internal.filter((m) => !m.active || m.state.state !== "up" || alerted.has(m.id) || availLow(m));
  const internalOk = internal.filter((m) => !internalBad.includes(m));
  const shownAbove = new Set([...hbShown.map((m) => m.id), ...expiryShown.map(({ m }) => m.id), ...internalBad.map((m) => m.id)]);
  const quietHealthy = healthy.filter((m) => !shownAbove.has(m.id));
  const otherHealthy = quietHealthy.filter((m) => m.kind !== "internal");
  const stackRowHtml = (m) => `<tr><th scope="row" data-label="Dienst">${escapeHtml(m.name)}</th><td data-label="Zustand">${monitorStateBadge(m)}</td><td class="muted" data-label="Letzte Prüfung">${escapeHtml(m.state.lastDetail || "—")}</td><td class="num" data-label="24 h">${availCell(m.availability.h24)}</td><td class="num" data-label="7 d">${availCell(m.availability.d7)}</td><td class="num" data-label="30 d">${availCell(m.availability.d30)}</td></tr>`;
  const stackTableHtml = (rows, caption) => `<div class="table-wrap"><table class="data-table is-compact is-cards">
            <caption class="sr-only">${caption}</caption>
            <thead><tr><th scope="col">Dienst</th><th scope="col">Zustand</th><th scope="col">Letzte Prüfung</th><th scope="col" class="num">24 h</th><th scope="col" class="num">7 d</th><th scope="col" class="num">30 d</th></tr></thead>
            <tbody>${rows.map(stackRowHtml).join("")}</tbody>
          </table></div>`;
  // „Ohne Befund“ ist eingeklappt; die Zusammenfassung nennt knappe Verfügbarkeit.
  const healthyOpen = false;

  view.innerHTML = `
    <section class="card" aria-labelledby="ov-alerts">
      <div class="card-head">
        <h2 id="ov-alerts">Störungen und Warnungen</h2>
        <span class="muted">${criticalCount} ${criticalCount === 1 ? "Störung" : "Störungen"} · ${warningCount} ${warningCount === 1 ? "Warnung" : "Warnungen"}</span>
      </div>
      ${groups.length === 0
        ? `<div class="empty-state"><h3>${okText("Keine offenen Befunde")}</h3><p>Alle überwachten Dienste, Zertifikate und Domains sind unauffällig.</p></div>`
        : `<div class="alert-list">${groups.map(alertCardHtml).join("")}</div>`}
    </section>

    ${byCustomer.size === 0
      ? ""
      : `<section class="card mt-5" aria-labelledby="ov-customers">
      <h2 id="ov-customers">Betroffene Kunden</h2>
      <div class="table-wrap"><table class="data-table is-cards">
            <caption class="sr-only">Kunden mit offenen Befunden</caption>
            <thead><tr><th scope="col">Kunde</th><th scope="col" class="num">Störungen</th><th scope="col" class="num">Warnungen</th><th scope="col">Betroffen</th></tr></thead>
            <tbody>${[...byCustomer.values()]
              .sort((a, b) => b.critical - a.critical || b.warning - a.warning)
              .map(
                (e) => `<tr>
                  <th scope="row" data-label="Kunde">${customerNameHtml(e.customer)}</th>
                  <td class="num" data-label="Störungen">${e.critical || 0}</td>
                  <td class="num" data-label="Warnungen">${e.warning || 0}</td>
                  <td data-label="Betroffen">${escapeHtml(e.labels.join(", "))}</td>
                </tr>`
              )
              .join("")}</tbody>
          </table></div>
    </section>`}

    <section class="card mt-5" aria-labelledby="ov-backup">
      <div class="card-head">
        <h2 id="ov-backup">Backup &amp; Heartbeat</h2>
        <span class="muted">${heartbeats.length === 1 ? "1 Signalgeber" : `${heartbeats.length} Signalgeber`}: ${escapeHtml(hbScope)}</span>
      </div>
      ${heartbeats.length === 0
        ? `<p class="muted">Kein Heartbeat eingerichtet.</p>`
        : `${hbShown.length === 0 ? "" : `<div class="table-wrap"><table class="data-table is-cards">
            <caption class="sr-only">Signalgeber mit Abweichung oder ohne erstes Signal</caption>
            <thead><tr><th scope="col">Signalgeber</th><th scope="col">Kunde</th><th scope="col">Zustand</th><th scope="col">Letztes Signal</th></tr></thead>
            <tbody>${hbShown
              .map(
                (m) => `<tr>
                  <th scope="row" data-label="Signalgeber">${escapeHtml(m.name)}</th>
                  <td data-label="Kunde">${escapeHtml(customerName(m.customerId) || "stackintern")}</td>
                  <td data-label="Zustand">${monitorStateBadge(m)}</td>
                  <td data-label="Letztes Signal">${heartbeatSignalText(m)}</td>
                </tr>`
              )
              .join("")}</tbody>
          </table></div>`}
          ${hbQuiet > 0 ? `<p class="muted m-0 ${hbShown.length ? "mt-3" : ""}">${okText()} · ${hbQuiet === 1 ? "1 weiterer Signalgeber meldet" : `${hbQuiet} weitere Signalgeber melden`} pünktlich.</p>` : ""}`}
    </section>

    <section class="card mt-5" aria-labelledby="ov-expiry">
      <div class="card-head">
        <h2 id="ov-expiry">Zertifikate &amp; Domains</h2>
        <span class="muted">${expiring.length === 1 ? "1 Überwachung" : `${expiring.length} Überwachungen`}</span>
      </div>
      ${expiring.length === 0
        ? `<p class="muted">Keine Zertifikats- oder Domainüberwachung eingerichtet.</p>`
        : `${expiryShown.length === 0 ? "" : `<div class="table-wrap"><table class="data-table is-cards">
            <caption class="sr-only">Zertifikate und Domains mit Befund oder unter ${EXPIRY_SOON_DAYS} Tagen Restlaufzeit, am kürzesten laufende zuerst</caption>
            <thead><tr><th scope="col">Host</th><th scope="col">Art</th><th scope="col">Zustand</th><th scope="col" class="num">Restlaufzeit</th><th scope="col">Gültig bis</th></tr></thead>
            <tbody>${expiryShown
              .map(({ m, days }) => {
                const warn = m.state.lastMeta?.warn;
                const badge = m.state.state !== "up" || !m.active
                  ? monitorStateBadge(m)
                  : warn
                    ? signed("!", days != null && days <= 3 ? "Läuft sehr bald ab" : "Läuft bald ab", days != null && days <= 3 ? "st-crit" : "st-warn")
                    : days != null && days < EXPIRY_SOON_DAYS
                      ? signed("!", "Läuft bald ab", "st-warn")
                      : stateBadge("up");
                return `<tr>
                  <th scope="row" data-label="Host">${escapeHtml(m.name.replace("Zertifikat ", ""))}</th>
                  <td data-label="Art">${escapeHtml(KIND_LABELS[m.kind] || m.kind)}</td>
                  <td data-label="Zustand">${badge}</td>
                  <td class="num" data-label="Restlaufzeit">${days == null ? "—" : `${days} Tage`}</td>
                  <td data-label="Gültig bis">${escapeHtml(m.state.lastDetail || "—")}</td>
                </tr>`;
              })
              .join("")}</tbody>
          </table></div>`}
          ${expiryQuiet.length > 0 ? `<p class="muted m-0 ${expiryShown.length ? "mt-3" : ""}">${okText()} · ${expiryQuiet.length === 1 ? "1 weitere Überwachung" : `${expiryQuiet.length} weitere Überwachungen`} mit mehr als ${EXPIRY_SOON_DAYS} Tagen Restlaufzeit${nextQuiet ? ` (nächster Ablauf in ${nextQuiet.days} Tagen: ${escapeHtml(nextQuiet.m.name.replace("Zertifikat ", ""))})` : ""}.</p>` : ""}`}
    </section>

    ${internalBad.length === 0 && !diskHigh
      ? ""
      : `<section class="card mt-5" aria-labelledby="ov-stack">
      <div class="card-head">
        <h2 id="ov-stack">Stack-Dienste mit Abweichung</h2>
        <span class="muted">${internalBad.length === 1 ? "1 Dienst" : `${internalBad.length} Dienste`}${diskHigh ? " · Festplatte" : ""}</span>
      </div>
      ${internalBad.length === 0 ? "" : stackTableHtml(internalBad, "Stack-Dienste mit Abweichung, Zustand und Verfügbarkeit über 24 Stunden, 7 und 30 Tage")}
      ${diskHigh ? `<dl class="facts ${internalBad.length ? "mt-5" : ""}">${diskHtml}</dl>` : ""}
    </section>`}

    <section class="card mt-5" aria-labelledby="ov-healthy">
      <h2 id="ov-healthy">Ohne Befund</h2>
      <p class="muted">Stack-Dienste mit Verfügbarkeit, Speicher und alle weiteren unauffälligen Monitore. Was abweicht, steht weiter oben.</p>
      <details class="fold healthy-details"${healthyOpen ? " open" : ""}>
        <summary><span>${quietHealthy.length === 1 ? "1 Dienst ohne Befund" : `${quietHealthy.length} Dienste ohne Befund`}</span></summary>
        <div class="fold-body">
          ${internalOk.length === 0 ? "" : `<h3>Stack-Dienste</h3>
          ${stackTableHtml(internalOk, "Stack-Dienste mit Zustand und Verfügbarkeit über 24 Stunden, 7 und 30 Tage")}`}
          ${diskHigh ? "" : `<h3${internalOk.length ? ' class="mt-5"' : ""}>Speicher</h3>
          <dl class="facts">${diskHtml}</dl>`}
          ${otherHealthy.length === 0 ? "" : `<h3 class="mt-5">Weitere Monitore ohne Befund</h3>
          <ul class="healthy-list">
            ${otherHealthy.map((m) => {
              // Neu angelegt und noch nie geprüft (Zustand unknown): kein Haken, sondern „– noch nicht geprüft“ (Schlussreview W3).
              const unchecked = !m.state || m.state.state === "unknown";
              return `<li><span aria-hidden="true">${unchecked ? "–" : "✓"}</span> ${escapeHtml(m.name)} <span class="muted">${escapeHtml(KIND_LABELS[m.kind] || m.kind)}${unchecked ? " · noch nicht geprüft" : ""}</span></li>`;
            }).join("")}
          </ul>`}
        </div>
      </details>
    </section>
  `;
  announceAlertChange(groups);
}

// Aktionen der Alarmkarten. Einmal am Container registriert (kein `onclick=`, CSP-konform), der
// Container selbst wird beim Neuzeichnen nicht ersetzt — nur sein Inhalt.
function wireAlertActions() {
  view.addEventListener("click", async (ev) => {
    const trigger = ev.target.closest("[data-alert-action]");
    if (!trigger) return;
    ev.preventDefault();
    const action = trigger.dataset.alertAction;
    const monitorId = Number(trigger.dataset.monitor);
    if (action === "incidents") {
      setActiveTab("maintenance");
      return;
    }
    if (action === "open") {
      openMonitorDetail(monitorId);
      return;
    }
    if (action === "ack") {
      openAckDialog(monitorId);
      return;
    }
    if (action === "escalate") {
      openEscalateDialog(monitorId);
      return;
    }
    try {
      if (action === "unack") {
        await api(`/api/monitors/${monitorId}/unack`, { method: "POST", body: {} });
      } else if (action === "assign") {
        // Ohne `owner` im Rumpf setzt der Server den angemeldeten Nutzer — die Oberfläche
        // schickt keinen Namen mehr, den der Server erst wieder einem Konto zuordnen müsste.
        await api(`/api/monitors/${monitorId}/assign`, { method: "POST", body: {} });
      } else if (action === "unassign") {
        await api(`/api/monitors/${monitorId}/assign`, { method: "POST", body: { owner: "" } });
      }
      render();
    } catch (err) {
      announceError(err.message);
      stackDialog.error(err.message);
    }
  });
}

function openAckDialog(monitorId) {
  const overlay = openDialog(`
    <h2>Alarm quittieren</h2>
    <form id="ack-form" class="field-group">
      ${field(`<label for="ack-note">Notiz (optional)</label>`, `<input id="ack-note" maxlength="500" placeholder="Ursache bekannt, Techniker unterwegs">`)}
      ${field(`<label for="ack-until">Ruhig stellen für</label>`, `<select id="ack-until">
        ${me.isAdmin ? `<option value="">bis der Monitor sich erholt</option>` : ""}
        <option value="60">1 Stunde</option>
        <option value="240">4 Stunden</option>
        <option value="1440"${me.isAdmin ? "" : " selected"}>24 Stunden</option>
        <option value="10080">7 Tage</option>
      </select>${me.isAdmin ? "" : `<span class="hint">Ohne Frist quittieren dürfen nur Administratoren.</span>`}`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="ack-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Quittieren</button>
      </div>
    </form>
  `);
  overlay.querySelector("#ack-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#ack-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const minutes = overlay.querySelector("#ack-until").value;
    try {
      await api(`/api/monitors/${monitorId}/ack`, {
        method: "POST",
        body: { note: overlay.querySelector("#ack-note").value, untilMinutes: minutes ? Number(minutes) : null },
      });
      overlay.remove();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

function openEscalateDialog(monitorId) {
  const overlay = openDialog(`
    <h2>Alarm eskalieren</h2>
    <form id="escalate-form" class="field-group">
      ${field(`<label for="escalate-to">An wen</label>`, `<input id="escalate-to" required maxlength="120" placeholder="Rufbereitschaft / Name">`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="escalate-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Eskalieren</button>
      </div>
    </form>
  `);
  overlay.querySelector("#escalate-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#escalate-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      await api(`/api/monitors/${monitorId}/escalate`, { method: "POST", body: { to: overlay.querySelector("#escalate-to").value } });
      overlay.remove();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Monitore -------------------------------------------------------------------------------------
let monitorsFilter = { customerId: "" };

async function renderMonitors() {
  await loadCustomers();
  consumePendingCustomerParam(); // uuid aus dem Deep-Link jetzt auflösbar
  await loadKindIntervals();
  const data = await api("/api/monitors?locked=false");
  const monitors = data.monitors.filter((m) => m.kind !== "heartbeat");
  const filtered = monitorsFilter.customerId ? monitors.filter((m) => String(m.customerId) === monitorsFilter.customerId) : monitors;

  view.innerHTML = `
    <div class="toolbar mb-4">
      <select id="filter-customer" aria-label="Monitore nach Kunde filtern" class="mw-220">
        <option value="">Alle Kunden</option>
        ${customersCache
          .filter((c) => c.active)
          .map((c) => `<option value="${c.id}" ${monitorsFilter.customerId === String(c.id) ? "selected" : ""}>${escapeHtml(customerLabel(c))}</option>`)
          .join("")}
      </select>
      <span class="spacer"></span>
      ${can("status.monitore") ? `<button class="btn btn-ghost" id="manage-customers-btn">Kunden verwalten</button>` : ""}
    </div>
    <div id="monitors-body"></div>
  `;
  document.getElementById("filter-customer").addEventListener("change", (e) => {
    monitorsFilter.customerId = e.target.value;
    renderMonitors();
  });
  if (can("status.monitore")) {
    document.getElementById("manage-customers-btn").addEventListener("click", () => openCustomersDialog());
  }
  if (activeTab === "monitors") setHeaderAction(can("status.monitore") ? { label: "Monitor anlegen", onClick: () => openMonitorDialog(null) } : null);

  const body = document.getElementById("monitors-body");
  if (filtered.length === 0) {
    const isFiltered = !!monitorsFilter.customerId;
    body.innerHTML = isFiltered
      ? `<div class="empty-state"><h2>Keine Monitore für diesen Kunden</h2><p>Anderen Kunden wählen oder den Filter zurücksetzen.</p><button type="button" class="btn btn-ghost" id="monitors-filter-reset">Filter zurücksetzen</button></div>`
      : `<div class="empty-state"><h2>Keine Monitore</h2><p>Noch kein externer Monitor angelegt.</p>${can("status.monitore") ? `<button type="button" class="btn btn-secondary" id="monitor-new-empty">Monitor anlegen</button>` : ""}</div>`;
    document.getElementById("monitors-filter-reset")?.addEventListener("click", () => { monitorsFilter.customerId = ""; renderMonitors(); });
    document.getElementById("monitor-new-empty")?.addEventListener("click", () => openMonitorDialog(null));
    return;
  }
  // Der Name ist ein echter Link, nicht nur eine klickbare Zeile: damit hat der Eintrag für
  // Screenreader einen Namen, ist per Tastatur erreichbar und lässt sich mit Strg-Klick in einem
  // neuen Tab öffnen (Befund Frontend/A11y, Abschnitt 5). Die Zeile bleibt klickbar und delegiert
  // an genau diesen Link.
  body.innerHTML = `<div class="table-wrap"><table class="data-table is-cards">
    <caption class="sr-only">Monitore mit Zustand und Verfügbarkeit</caption>
    <thead><tr><th scope="col">Name</th><th scope="col">Kunde</th><th scope="col">Typ</th><th scope="col">Zustand</th><th scope="col" class="num">24 h</th><th scope="col" class="num">7 d</th><th scope="col" class="num">30 d</th><th scope="col" class="num">90 d</th><th scope="col">Letzte Prüfung</th></tr></thead>
    <tbody>${filtered
      .map(
        (m) => `<tr data-id="${m.id}" class="monitor-row">
      <th scope="row" data-label="Name"><a class="row-link" href="#/monitors?monitor=${m.id}">${escapeHtml(m.name)}</a>${m.active ? "" : ` <span class="badge">Pausiert</span>`}</th>
      <td data-label="Kunde">${escapeHtml(customerName(m.customerId) || "—")}</td>
      <td data-label="Typ">${escapeHtml(KIND_LABELS[m.kind] || m.kind)}</td>
      <td data-label="Zustand">${monitorStateBadge(m)}</td>
      <td class="num" data-label="24 h">${fmtPct(m.availability.h24)}</td>
      <td class="num" data-label="7 d">${fmtPct(m.availability.d7)}</td>
      <td class="num" data-label="30 d">${fmtPct(m.availability.d30)}</td>
      <td class="num" data-label="90 d">${fmtPct(m.availability.d90)}</td>
      <td class="mono" data-label="Letzte Prüfung">${fmtDate(m.state.lastCheckAt)}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
  // Kein zusätzlicher Zeilen-Klickzuhörer: `.row-link::after` (shared/tokens.css) spannt den Link
  // über die ganze Zeile, der Bezugsrahmen steht in styles.css. Ein zweiter Mechanismus daneben
  // wäre toter Code und verdeckte beim Lesen, dass der erste schon alles erledigt
  // (docs/plans/2026-09-22-review1-frontend.md, Befund B20).
}

// Every dialog form in this file builds its fields with this helper — shared/tokens.css's .field
// (display:flex column) is what actually stacks a label above its control and gives the control
// full width; a bare <label> next to an <input> with neither wrapped just flows inline. Learned
// this live: the first version of every dialog here rendered as a jumbled single-line mess.
function field(labelHtml, controlHtml) {
  return `<div class="field">${labelHtml}${controlHtml}</div>`;
}

function monitorFormFields(kind, m) {
  const cfg = m?.config || {};
  if (kind === "http") {
    return (
      field(`<label for="mf-target">URL</label>`, `<input id="mf-target" type="url" required placeholder="https://kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label for="mf-method">Methode</label>`,
        `<select id="mf-method"><option ${cfg.method !== "POST" && cfg.method !== "HEAD" ? "selected" : ""}>GET</option><option ${cfg.method === "POST" ? "selected" : ""}>POST</option><option ${cfg.method === "HEAD" ? "selected" : ""}>HEAD</option></select>`
      ) +
      field(`<label for="mf-keyword">Schlüsselwort im Inhalt (optional)</label>`, `<input id="mf-keyword" value="${escapeHtml(cfg.keyword || "")}">`) +
      field(`<label for="mf-basic-user">Basic-Auth Benutzer (optional)</label>`, `<input id="mf-basic-user" value="${escapeHtml(cfg.basicAuthUser || "")}">`) +
      field(`<label for="mf-basic-pass">Basic-Auth Passwort (optional)</label>`, `<input id="mf-basic-pass" type="password" value="${escapeHtml(cfg.basicAuthPass || "")}">`) +
      field(`<label for="mf-latency">Max. Antwortzeit in ms (optional)</label>`, `<input id="mf-latency" type="number" min="0" value="${cfg.maxLatencyMs || ""}">`)
    );
  }
  if (kind === "tcp") {
    return field(`<label for="mf-target">Ziel (host:port)</label>`, `<input id="mf-target" required placeholder="mail.kunde.de:993" value="${escapeHtml(m?.target || "")}">`);
  }
  if (kind === "ping") {
    return field(`<label for="mf-target">Host oder IP</label>`, `<input id="mf-target" required placeholder="router.kunde.de" value="${escapeHtml(m?.target || "")}">`);
  }
  if (kind === "dns") {
    return (
      field(`<label for="mf-target">Hostname</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label for="mf-dnstype">Eintragstyp</label>`,
        `<select id="mf-dnstype">${["A", "AAAA", "MX", "TXT", "NS", "CNAME"].map((t) => `<option ${cfg.dnsType === t ? "selected" : ""}>${t}</option>`).join("")}</select>`
      ) +
      field(`<label for="mf-dnsexpected">Erwarteter Wert enthält (optional)</label>`, `<input id="mf-dnsexpected" value="${escapeHtml(cfg.dnsExpected || "")}">`)
    );
  }
  if (kind === "tls") {
    return (
      field(`<label for="mf-target">Host[:Port]</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de:443" value="${escapeHtml(m?.target || "")}">`) +
      field(`<label for="mf-warndays">Warnung ab wie vielen Tagen vor Ablauf</label>`, `<input id="mf-warndays" type="number" min="1" max="180" value="${cfg.tlsWarnDays ?? 21}">`)
    );
  }
  if (kind === "blacklist") {
    return field(
      `<label for="mf-target">Hostname oder IPv4-Adresse</label>`,
      `<input id="mf-target" required placeholder="mail.kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">
       <p class="muted">DNSBLs führen ausschließlich IPv4-Adressen. Ein Hostname wird zur ersten A-Adresse aufgelöst.</p>`
    );
  }
  if (kind === "domain") {
    return (
      field(`<label for="mf-target">Domain</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label for="mf-domainwarn">Warnung ab wie vielen Tagen vor Ablauf</label>`,
        `<input id="mf-domainwarn" type="number" min="1" max="180" value="${cfg.domainWarnDays ?? 30}">
         <p class="muted">Manche Registrys (z. B. DENIC für .de) veröffentlichen kein Ablaufdatum — der Monitor prüft dann nur, ob Whois antwortet.</p>`
      )
    );
  }
  if (kind === "dmarc") {
    return (
      field(`<label for="mf-target">Domain</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      `<div class="field is-full"><p class="muted">Wertet die DMARC-Sammelberichte (rua) aus, die über den Mail-Konnektor ankommen (Einstellungen → E-Mail → „Ordner für DMARC-Berichte“). Der DMARC-Eintrag der Domain muss auf dieses Postfach zeigen, z. B. <span class="mono">rua=mailto:dmarc@…</span>.</p></div>` +
      field(`<label for="mf-dmarcdays">Zeitraum (Tage)</label>`, `<input id="mf-dmarcdays" type="number" min="1" max="30" value="${cfg.dmarcWindowDays ?? 7}">`) +
      field(`<label for="mf-dmarcmax">Warnschwelle (Prozent)</label>`, `<input id="mf-dmarcmax" type="number" min="0" max="100" step="0.5" value="${cfg.dmarcMaxFailPercent ?? 2}"><p class="hint">Warnung ab diesem Anteil durchgefallener Mails.</p>`)
    );
  }
  if (kind === "emailsec") {
    return (
      field(`<label for="mf-target">Domain</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label for="mf-dkim">Zusätzliche DKIM-Selektoren</label>`,
        `<input id="mf-dkim" placeholder="s1, mail" value="${escapeHtml((cfg.dkimSelectors || []).join(", "))}">
         <p class="hint">Optional, kommagetrennt. Gängige Selektoren werden ohnehin automatisch versucht.</p>`
      ) +
      field(
        `<label>DKIM verlangen</label>`,
        `<label class="chip"><input type="checkbox" id="mf-requiredkim" ${cfg.requireDkim ? "checked" : ""} class="mr-1">Ohne gefundenen DKIM-Selektor gilt der Monitor als gestört</label>`
      ) +
      field(
        `<label>DMARC-Durchsetzung verlangen</label>`,
        `<label class="chip"><input type="checkbox" id="mf-requiredmarc" ${cfg.requireDmarcEnforce ? "checked" : ""} class="mr-1">p=none gilt als gestört statt nur als Warnung</label>`
      )
    );
  }
  if (kind === "dnsdrift") {
    const selected = Array.isArray(cfg.types) && cfg.types.length ? cfg.types : DEFAULT_DRIFT_TYPES;
    return (
      field(`<label for="mf-target">Domain oder Hostname</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label>Überwachte Eintragstypen</label>`,
        `<div class="chips" id="mf-drift-types">${DRIFT_TYPES.map(
          (t) => `<label class="chip"><input type="checkbox" value="${t}" ${selected.includes(t) ? "checked" : ""} class="mr-1">${t}</label>`
        ).join("")}</div>
         <p class="muted">Die Basis wird beim Speichern erfasst. Ändern sich Ziel oder Typen, wird sie neu erfasst.</p>`
      )
    );
  }
  if (kind === "smtp") {
    return (
      // Kein zweites Port-Feld: ein Select neben einem Ziel, das selbst einen Port tragen darf,
      // hat den eingetippten `:2525` stillschweigend überschrieben. Das Ziel ist die eine Quelle.
      field(
        `<label for="mf-target">Mailserver (host[:port])</label>`,
        `<input id="mf-target" required placeholder="mail.kunde.de:587" value="${escapeHtml(m?.target || "")}">
         <p class="muted">Port 25 ist ausgehend auf vielen Servern gesperrt — für Prüfungen von hier meist 587 (STARTTLS) oder 465 (TLS) verwenden. Kein IPv6-Literal.</p>`
      ) +
      field(
        `<label>STARTTLS</label>`,
        `<label class="chip"><input type="checkbox" id="mf-starttls" ${cfg.starttls === false ? "" : "checked"} class="mr-1">STARTTLS nutzen, wenn der Server es anbietet</label>`
      ) +
      field(
        `<label>Reverse-DNS</label>`,
        `<label class="chip"><input type="checkbox" id="mf-requireptr" ${cfg.requirePtr === false ? "" : "checked"} class="mr-1">Bei fehlendem PTR-Eintrag warnen</label>
         <span class="hint">Abschalten für Cloud-Mailer, deren Eingangsserver keinen Reverse-Eintrag haben.</span>`
      ) +
      // 180 wie beim tls-Monitor: darüber lehnt validateKindConfig serverseitig ab.
      field(`<label for="mf-smtpwarn">Warnung ab (Tage)</label>`, `<input id="mf-smtpwarn" type="number" min="1" max="180" value="${cfg.tlsWarnDays ?? 21}"><span class="hint">So viele Tage vor Zertifikatsablauf.</span>`)
    );
  }
  return "";
}

function collectMonitorConfig(kind) {
  if (kind === "http") {
    return {
      method: document.getElementById("mf-method").value,
      keyword: document.getElementById("mf-keyword").value || undefined,
      basicAuthUser: document.getElementById("mf-basic-user").value || undefined,
      basicAuthPass: document.getElementById("mf-basic-pass").value || undefined,
      maxLatencyMs: document.getElementById("mf-latency").value ? Number(document.getElementById("mf-latency").value) : undefined,
    };
  }
  if (kind === "dns") {
    return { dnsType: document.getElementById("mf-dnstype").value, dnsExpected: document.getElementById("mf-dnsexpected").value || undefined };
  }
  if (kind === "tls") {
    return { tlsWarnDays: Number(document.getElementById("mf-warndays").value) || 21 };
  }
  if (kind === "domain") {
    return { domainWarnDays: Number(document.getElementById("mf-domainwarn").value) || 30 };
  }
  if (kind === "emailsec") {
    const raw = document.getElementById("mf-dkim").value || "";
    const dkimSelectors = raw.split(",").map((s) => s.trim()).filter(Boolean);
    return {
      dkimSelectors,
      requireDkim: document.getElementById("mf-requiredkim").checked,
      requireDmarcEnforce: document.getElementById("mf-requiredmarc").checked,
    };
  }
  if (kind === "dmarc") {
    return {
      dmarcWindowDays: Number(document.getElementById("mf-dmarcdays").value) || 7,
      dmarcMaxFailPercent: Number(document.getElementById("mf-dmarcmax").value),
    };
  }
  if (kind === "dnsdrift") {
    const types = [...document.querySelectorAll("#mf-drift-types input:checked")].map((el) => el.value);
    // Die Basis schickt der Client nie mit — sie wird ausschließlich serverseitig erfasst.
    return { types };
  }
  if (kind === "smtp") {
    // Kein `port`: der Port steht im Ziel (host[:port]). Schickte die Oberfläche hier einen mit,
    // gewänne er im Checker über die Eingabe des Admins.
    return {
      starttls: document.getElementById("mf-starttls").checked,
      requirePtr: document.getElementById("mf-requireptr").checked,
      tlsWarnDays: Number(document.getElementById("mf-smtpwarn").value) || 21,
    };
  }
  return {};
}

// Jeder Dialog dieser App geht durch diese eine Funktion — Monitor, Heartbeat, Kunden, Wartungsfenster,
// Störung, Kunden-Seite. Rahmen, ARIA, Fokusfalle, Esc, Klick daneben und Fokusrückgabe kommen aus
// stackDialog.open (shared/dialog.js). Zurück kommt das Overlay-Element: `.querySelector` sucht im Dialog,
// `.remove()` / `.close()` schließt ihn und gibt den Fokus an den Öffner zurück.
function openDialog(html, options = {}) {
  const dlg = stackDialog.open(html, { label: options.label || "Dialog" });
  wireTableRegions(dlg.card);
  return dlg;
}

// Rückfragen laufen über den zentralen Baustein /shared/dialog.js (Bauregel 22) — keine
// app-eigene Kopie mehr. Die Hülle bleibt nur, damit die Aufrufstellen kurz bleiben.
function confirmDialog(message, options = {}) {
  return window.stackDialog.confirm(message, { title: "Bestätigen", confirmLabel: "Löschen", ...options });
}

// Every dialog across the app (monitor, heartbeat, maintenance window, incident, public page)
// picks a customer from a <select>, but nothing ever creates one — this is the one place that
// does, reachable from the "Kunden verwalten" button next to the customer filter on the
// Monitore tab.
async function openCustomersDialog() {
  await loadCustomers();
  let editingId = null;
  let showInactive = false;
  const overlay = openDialog(`
    <h2>Kunden verwalten</h2>
    <div class="toolbar">
      <label class="switch-line"><input type="checkbox" role="switch" id="customers-show-inactive"> <span>Inaktive anzeigen (<span id="customers-inactive-count">0</span>)</span></label>
    </div>
    <div id="customers-list"></div>
    <form id="customer-add-form" class="field-group mt-4">
      ${field(`<label for="customer-name">Neuer Kunde</label>`, `<input id="customer-name" required placeholder="Kunde Beispiel GmbH">`)}
      <p class="muted m-0">Adresse und Ansprechpartner pflegst du im Kundenstamm.</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="customers-close">Schließen</button>
        <button type="submit" class="btn btn-primary" id="customer-submit-btn">Anlegen</button>
      </div>
    </form>
  `);
  const nameInput = overlay.querySelector("#customer-name");
  const submitBtn = overlay.querySelector("#customer-submit-btn");
  // Wiederherstellen passiert im Kundenstamm, nicht hier — ein im Papierkorb liegender Kunde
  // bekommt deshalb nur noch Name, Wort "im Papierkorb" und den Link dorthin, kein Umbenennen/
  // Löschen mehr (beides würde hier ins Leere laufen bzw. ist am zentralen Datensatz ohnehin nicht
  // mehr sinnvoll).
  function renderList() {
    const listEl = overlay.querySelector("#customers-list");
    const visible = customersCache.filter((c) => c.active || showInactive);
    overlay.querySelector("#customers-inactive-count").textContent = String(customersCache.filter((c) => !c.active).length);
    listEl.innerHTML =
      visible.length === 0
        ? `<p class="muted">${showInactive ? "Keine Kunden." : "Noch keine Kunden."}</p>`
        : `<ul class="list customers-manage-list">${visible
            .map((c) => {
              const openLink = customersAppLink(c.centralId);
              // Aufbau der Listenzeile aus tokens.css (.name, .meta, .actions): Name und Link untereinander,
              // Knöpfe rechts in einer Zeile — vorher drückten sich alle drei in schmale Spalten.
              const linkHtml = openLink ? `<div class="meta"><a href="${escapeHtml(openLink)}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a></div>` : "";
              if (!c.active) {
                return `<li class="list-row">
                  <div><div class="name">${escapeHtml(customerLabel(c))} <span class="badge">im Papierkorb</span></div>${linkHtml}</div>
                </li>`;
              }
              return `<li class="list-row" data-row-menu="customer">
                <div><div class="name">${escapeHtml(customerLabel(c))}</div>${linkHtml}</div>
                <span class="actions">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${c.name}`) : ""}</span>
                <div data-row-actions hidden>
                  <button type="button" class="btn btn-secondary btn-sm customer-edit-btn" data-id="${c.id}">Umbenennen</button>
                  <button type="button" class="btn btn-sm btn-danger customer-delete-btn" data-id="${c.id}">Löschen</button>
                </div>
              </li>`;
            })
            .join("")}</ul>`;
    listEl.querySelectorAll(".customer-edit-btn").forEach((btn) =>
      btn.addEventListener("click", () => {
        const c = customersCache.find((x) => String(x.id) === btn.dataset.id);
        if (!c) return;
        editingId = c.id;
        nameInput.value = c.name;
        submitBtn.textContent = "Speichern";
        nameInput.focus();
      })
    );
    listEl.querySelectorAll(".customer-delete-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!(await confirmDialog("Kunden wirklich entfernen? Zentral verwaltete Kunden werden nur deaktiviert, zugehörige Daten bleiben erhalten."))) return;
        try {
          await api(`/api/customers/${btn.dataset.id}`, { method: "DELETE" });
          await loadCustomers();
          renderList();
        } catch (err) {
          stackDialog.fieldError(overlay, err.message);
        }
      })
    );
  }
  renderList();
  overlay.querySelector("#customers-show-inactive").addEventListener("change", (e) => {
    showInactive = e.target.checked;
    renderList();
  });
  overlay.querySelector("#customers-close").addEventListener("click", () => { overlay.remove(); render(); });
  overlay.querySelector("#customer-add-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      if (editingId) {
        await api(`/api/customers/${editingId}`, { method: "PUT", body: { name: nameInput.value } });
      } else {
        await api("/api/customers", { method: "POST", body: { name: nameInput.value } });
      }
      editingId = null;
      submitBtn.textContent = "Anlegen";
      document.getElementById("customer-name").value = "";
      await loadCustomers();
      renderList();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// Optionen für „Hängt ab von": jeder andere aktive Monitor außer dem gerade bearbeiteten selbst.
// Ringschlüsse über mehrere Stufen prüft der Server verbindlich (lib/dependencies.js) — hier reicht
// die einfache Vorauswahl, damit niemand versehentlich sich selbst wählt.
function dependsOnOptionsHtml(monitors, excludeId, selectedId) {
  const options = monitors.filter((m) => m.id !== excludeId);
  return (
    `<option value="">Keine Abhängigkeit</option>` +
    options
      .map((m) => `<option value="${m.id}" ${String(selectedId ?? "") === String(m.id) ? "selected" : ""}>${escapeHtml(m.name)}${m.customerId ? ` (${escapeHtml(customerName(m.customerId) || "")})` : ""}</option>`)
      .join("")
  );
}

// Paket P7 auto-vorgaenge: „Ticket bei Störung" als Dreistufe. customerAuto: Kundenschalter
// „Automatische Vorgänge" (true/false), null = Monitor ohne Kunden, undefined = noch unbekannt.
const TICKET_MODE_WORDS = { inherit: "Kundenvorgabe", always: "immer", never: "nie" };
function ticketModeOptionsHtml(mode, customerAuto) {
  const inheritHint = customerAuto === true ? " (derzeit an)" : customerAuto === false ? " (derzeit aus)" : customerAuto === null ? " (ohne Kunde: aus)" : "";
  return Object.entries(TICKET_MODE_WORDS)
    .map(([value, word]) => `<option value="${value}"${value === mode ? " selected" : ""}>${escapeHtml(word + (value === "inherit" ? inheritHint : ""))}</option>`)
    .join("");
}

function ticketModeText(m) {
  return `bei Störung: ${TICKET_MODE_WORDS[m.ticketMode] || TICKET_MODE_WORDS.inherit}`;
}

// Zusatz „(derzeit an/aus)" an „Kundenvorgabe" nach dem gewählten Kunden nachziehen.
async function refreshTicketModeOptions(overlay) {
  const select = overlay.querySelector("#mf-ticket-mode");
  const customerId = overlay.querySelector("#mf-customer").value;
  let auto = null;
  if (customerId) {
    try {
      auto = (await api(`/api/automation?customerId=${encodeURIComponent(customerId)}`)).autoTickets;
    } catch {
      auto = undefined;
    }
  }
  const current = select.value;
  select.innerHTML = ticketModeOptionsHtml(current, auto);
}

async function openMonitorDialog(monitor) {
  // Für „Hängt ab von" gebraucht — vor dem Öffnen laden, damit das Formular gleich vollständig
  // dasteht statt nachträglich zu springen.
  const allMonitors = (await api("/api/monitors?summary=0")).monitors;
  const overlay = openDialog(`
    <h2>${monitor ? "Monitor bearbeiten" : "Neuer Monitor"}</h2>
    <form id="monitor-form" class="field-group">
      ${field(`<label for="mf-name">Name</label>`, `<input id="mf-name" required value="${escapeHtml(monitor?.name || "")}">`)}
      ${field(`<label for="mf-customer">Kunde</label>`, `<select id="mf-customer">${customerOptionsHtml(monitor?.customerId)}</select>`)}
      ${field(
        `<label for="mf-kind">Typ</label>`,
        `<select id="mf-kind" ${monitor ? "disabled" : ""}>${SELECTABLE_KINDS.map((k) => `<option value="${k}" ${monitor?.kind === k ? "selected" : ""}>${KIND_LABELS[k]}</option>`).join("")}</select>`
      )}
      <div id="mf-kind-fields" class="field-row"></div>
      ${field(
        `<label for="mf-interval">Intervall (Minuten)</label>`,
        `<input id="mf-interval" type="number" min="1" max="1440" value="${monitor ? Math.round(monitor.intervalSeconds / 60) : 5}">
         <p class="muted" id="mf-interval-hint"></p>`
      )}
      ${field(`<label for="mf-retries">Wiederholungen vor „gestört“</label>`, `<input id="mf-retries" type="number" min="1" max="10" value="${monitor?.retriesBeforeDown || 2}">`)}
      ${field(
        `<label for="mf-depends-on">Hängt ab von</label>`,
        `<select id="mf-depends-on">${dependsOnOptionsHtml(allMonitors, monitor?.id ?? null, monitor?.dependsOnId ?? "")}</select>
         <p class="muted">Ist der gewählte Monitor gestört, gilt eine Störung hier als Folge davon: kein eigener Alarm über Kanäle oder Mail, aber weiterhin ein Ausfall (zählt in die Verfügbarkeit, in Listen als „Folge von …“ zu sehen).</p>`
      )}
      ${field(
        `<label for="mf-ticket-mode">Ticket bei Störung</label>`,
        `<select id="mf-ticket-mode">${ticketModeOptionsHtml(monitor?.ticketMode || "inherit", undefined)}</select>
         <p class="muted">Meldet eine Störung als Ticket im Service Desk und vermerkt dort die Erholung. Nicht im Wartungsfenster und nicht für Folgestörungen. „Kundenvorgabe“ folgt dem Schalter „Automatische Vorgänge“ in der Kundenakte; ohne Kunden entsteht dann kein Ticket.</p>`
      )}
      <label class="switch-line"><input type="checkbox" role="switch" id="mf-portal-visible" ${monitor?.portalVisible ? "checked" : ""}> Im Kundenportal zeigen</label>
      ${field(
        `<label for="mf-portal-name">Name im Kundenportal</label>`,
        `<input id="mf-portal-name" maxlength="120" value="${escapeHtml(monitor?.portalName || "")}" placeholder="${escapeHtml(monitor?.name || "z. B. Website")}">
         <p class="muted">Nur mit Kunde. Der Kunde sieht im Portal diesen Namen, den Zustand als Wort und die Verfügbarkeit der letzten 30 Tage — nie Ziel, Adresse oder Fehlertext. Leer = Monitorname. Der Bereich „Status“ muss in der Kundenakte eingeschaltet sein.</p>`
      )}
      <p id="mf-test-result" class="muted"></p>
      <div class="actions">
        <button type="button" class="btn" id="mf-test-btn">Verbindung testen</button>
        <button type="button" class="btn btn-ghost" id="mf-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  const kindSelect = overlay.querySelector("#mf-kind");
  const fieldsEl = overlay.querySelector("#mf-kind-fields");
  const intervalEl = overlay.querySelector("#mf-interval");
  const intervalHintEl = overlay.querySelector("#mf-interval-hint");
  // Die Grenzen sind je Art verschieden (ein Whois-Monitor im Minutentakt wäre Missbrauch) — das
  // Feld übernimmt sie, damit die Ablehnung nicht erst vom Server kommt.
  function applyIntervalBounds(setDefault) {
    const bounds = intervalBounds(kindSelect.value);
    intervalEl.min = String(Math.max(1, Math.round(bounds.min / 60)));
    intervalEl.max = String(Math.round(bounds.max / 60));
    intervalHintEl.textContent = `Erlaubt: ${fmtMinutes(bounds.min)} bis ${fmtMinutes(bounds.max)} · Standard ${fmtMinutes(bounds.default)}`;
    if (setDefault) intervalEl.value = String(Math.round(bounds.default / 60));
  }
  function refreshFields() {
    fieldsEl.innerHTML = monitorFormFields(kindSelect.value, monitor);
  }
  refreshFields();
  applyIntervalBounds(false);
  kindSelect.addEventListener("change", () => {
    refreshFields();
    applyIntervalBounds(true);
  });
  overlay.querySelector("#mf-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#mf-customer").addEventListener("change", () => refreshTicketModeOptions(overlay));
  refreshTicketModeOptions(overlay);
  overlay.querySelector("#mf-test-btn").addEventListener("click", async () => {
    const resultEl = overlay.querySelector("#mf-test-result");
    resultEl.textContent = "Prüfe...";
    try {
      const body = { kind: kindSelect.value, target: overlay.querySelector("#mf-target")?.value, config: collectMonitorConfig(kindSelect.value) };
      const result = await api("/api/monitors/preview-test", { method: "POST", body });
      resultEl.textContent = (result.up ? "✓ " : "✕ ") + (result.detail || "");
      resultEl.className = result.up ? "flash" : "flash-error";
    } catch (err) {
      resultEl.textContent = "Test fehlgeschlagen: " + err.message;
      resultEl.className = "flash-error";
      announceError("Test fehlgeschlagen: " + err.message);
    }
  });
  overlay.querySelector("#monitor-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = {
      name: overlay.querySelector("#mf-name").value,
      customerId: overlay.querySelector("#mf-customer").value || null,
      kind: kindSelect.value,
      target: overlay.querySelector("#mf-target")?.value,
      config: collectMonitorConfig(kindSelect.value),
      intervalSeconds: Number(overlay.querySelector("#mf-interval").value) * 60,
      retriesBeforeDown: Number(overlay.querySelector("#mf-retries").value),
      dependsOnId: overlay.querySelector("#mf-depends-on").value || null,
      ticketMode: overlay.querySelector("#mf-ticket-mode").value,
      portalVisible: overlay.querySelector("#mf-portal-visible").checked,
      portalName: overlay.querySelector("#mf-portal-name").value.trim() || null,
    };
    try {
      if (monitor) await api(`/api/monitors/${monitor.id}`, { method: "PUT", body });
      else await api("/api/monitors", { method: "POST", body });
      overlay.remove();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- „Letztes Ergebnis" je Monitor-Art ------------------------------------------------------
// Die fünf Domain-/Mail-Arten liefern eine meta, die mehr sagt als die eine detail-Zeile: welche
// Liste gelistet hat, welcher DNS-Eintrag sich geändert hat, welche Erweiterungen der Mailserver
// kann. Ohne diese Blöcke bliebe das nur in der Datenbank stehen.
function factRow(label, value) {
  return `<div class="fact"><span>${escapeHtml(label)}</span><span>${value}</span></div>`;
}
const ISSUE_SEVERITY_WORDS = { fail: "Fehler", warn: "Warnung", info: "Hinweis" };
const ISSUE_SEVERITY_BADGES = { fail: "st-crit", warn: "st-warn", info: "badge-info" };

function blacklistMetaHtml(meta) {
  const rows = [
    ...meta.listed.map((l) => ({ label: l.label || l.zone, badge: "st-crit", word: "Gelistet", note: l.code || "" })),
    ...(meta.errors || []).map((e) => ({ label: e.label || e.zone, badge: "st-warn", word: "Ohne Antwort", note: e.error || "" })),
    ...(meta.skipped || []).map((s) => ({ label: s.label || s.zone, badge: "", word: "Nicht abfragbar", note: s.reason || "" })),
  ];
  return `<div class="facts">${factRow("Geprüfte IP", `<span class="mono">${escapeHtml(meta.ip || "—")}</span>`)}${factRow("Listen mit Antwort", String(meta.checked ?? "—"))}</div>
    ${
      rows.length === 0
        ? `<p class="muted">Alle geprüften Listen haben geantwortet, keine Listung.</p>`
        : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Abgefragte Blacklists und ihr Ergebnis</caption><thead><tr><th scope="col">Liste</th><th scope="col">Ergebnis</th><th scope="col">Hinweis</th></tr></thead><tbody>
          ${rows.map((r) => `<tr><td>${escapeHtml(r.label)}</td><td><span class="badge ${r.badge}">${r.word}</span></td><td class="mono">${escapeHtml(r.note)}</td></tr>`).join("")}
        </tbody></table></div>`
    }`;
}

function domainMetaHtml(meta) {
  if (meta.unknownExpiry) {
    return `<div class="facts">${factRow("Ablaufdatum", "Registry veröffentlicht keines")}${factRow("Registrar", escapeHtml(meta.registrar || "—"))}</div>`;
  }
  return `<div class="facts">
    ${factRow("Läuft ab am", escapeHtml(meta.expiresAt ? new Date(meta.expiresAt).toLocaleDateString("de-DE") : "—"))}
    ${factRow("Verbleibende Tage", meta.daysRemaining == null ? "—" : String(meta.daysRemaining))}
    ${factRow("Registrar", escapeHtml(meta.registrar || "—"))}
  </div>`;
}

function emailsecMetaHtml(meta) {
  const issues = meta.issues || [];
  return `<div class="facts">
    ${factRow("SPF", meta.spf?.present ? `vorhanden · ${meta.spf.lookups} Lookups` : "fehlt")}
    ${factRow("DKIM", (meta.dkim?.found || []).length ? escapeHtml((meta.dkim.found || []).join(", ")) : "kein Selektor gefunden")}
    ${factRow("DMARC", meta.dmarc?.present ? `vorhanden · p=${escapeHtml(meta.dmarc.policy || "?")}` : "fehlt")}
  </div>
  ${
    issues.length === 0
      ? `<p class="muted">Keine Beanstandungen.</p>`
      : `<ul class="list">${issues
          .map(
            (i) =>
              `<li class="list-row"><span class="badge ${ISSUE_SEVERITY_BADGES[i.severity] || ""}">${ISSUE_SEVERITY_WORDS[i.severity] || i.severity}</span> ${escapeHtml(i.text)}</li>`
          )
          .join("")}</ul>`
  }`;
}

function dnsdriftMetaHtml(meta, isAdmin) {
  const diff = meta.diff || [];
  return `<div class="facts">${factRow("Basis erfasst am", meta.baselineAt ? fmtDate(meta.baselineAt) : "—")}</div>
    ${
      diff.length === 0
        ? `<p class="muted">Keine Abweichung zur Basis.</p>`
        : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Abweichungen gegenüber der erfassten DNS-Basis</caption><thead><tr><th scope="col">Typ</th><th scope="col">Neu (+)</th><th scope="col">Entfallen (−)</th></tr></thead><tbody>
          ${diff
            .map(
              (d) =>
                `<tr><td>${escapeHtml(d.type)}</td><td class="mono">${(d.added || []).map((v) => escapeHtml(v)).join("<br>") || "—"}</td><td class="mono">${(d.removed || []).map((v) => escapeHtml(v)).join("<br>") || "—"}</td></tr>`
            )
            .join("")}
        </tbody></table></div>`
    }
    ${isAdmin ? `<div class="actions"><button type="button" class="btn btn-sm" id="md-rebaseline">Neue Basis übernehmen</button><span id="md-rebaseline-result" class="muted"></span></div>` : ""}`;
}

function smtpMetaHtml(meta) {
  return `<div class="facts">
    ${factRow("Begrüßung", `<span class="mono">${escapeHtml(meta.banner || "—")}</span>`)}
    ${factRow("Transportverschlüsselung", meta.starttls === true ? "aktiv" : meta.starttls === false ? "nicht angeboten" : "unbekannt")}
    ${factRow("Zertifikat gültig bis", meta.tlsValidTo ? `${escapeHtml(new Date(meta.tlsValidTo).toLocaleDateString("de-DE"))} (noch ${meta.tlsDaysRemaining} Tage)` : "—")}
    ${factRow("PTR (Reverse-DNS)", (meta.ptr || []).length ? `<span class="mono">${escapeHtml((meta.ptr || []).join(", "))}</span>` : "keiner")}
    ${factRow("Erweiterungen", (meta.extensions || []).length ? `<span class="mono">${escapeHtml((meta.extensions || []).join(", "))}</span>` : "—")}
  </div>`;
}

const DMARC_RESULT_WORDS = { pass: "bestanden", fail: "durchgefallen", none: "fehlt", softfail: "softfail", neutral: "neutral", temperror: "Fehler", permerror: "Fehler", policy: "Richtlinie", other: "sonstiges" };
function dmarcResultBadge(result) {
  return result === "pass" ? signed("✓", "bestanden", "st-ok") : signed("✕", DMARC_RESULT_WORDS[result] || result, "st-crit");
}
function dmarcMetaHtml(meta) {
  const pol = meta.policy || {};
  const top = meta.topFailing || [];
  return `<div class="facts">
    ${factRow("Zeitraum", `${meta.days} Tage · ${meta.reports} Berichte`)}
    ${factRow("Mails", `${meta.total} gesamt · ${meta.passed} bestanden · ${meta.failed} durchgefallen (${String(meta.failPercent).replace(".", ",")} %)`)}
    ${factRow("Nur SPF bzw. nur DKIM durchgefallen", `SPF ${meta.spfFail} · DKIM ${meta.dkimFail}`)}
    ${factRow("Veröffentlichte Richtlinie", pol.p ? `p=${escapeHtml(pol.p)}${pol.sp ? ` · sp=${escapeHtml(pol.sp)}` : ""}${pol.pct != null ? ` · pct=${pol.pct}` : ""}` : "—")}
    ${factRow("Berichtende", (meta.reporters || []).length ? escapeHtml(meta.reporters.join(", ")) : "—")}
    ${factRow("Letzter Bericht bis", meta.lastReportAt ? fmtDate(meta.lastReportAt) : "—")}
  </div>
  ${
    top.length === 0
      ? `<p class="muted">Keine durchgefallenen Absender im Zeitraum.</p>`
      : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Absender mit durchgefallenen Mails</caption><thead><tr><th scope="col">Absender-IP</th><th scope="col" class="num">Mails</th><th scope="col">SPF</th><th scope="col">DKIM</th><th scope="col">Behandlung</th></tr></thead><tbody>
        ${top
          .map(
            (s) =>
              `<tr><td class="mono">${escapeHtml(s.ip || "—")}</td><td class="num">${s.count}</td><td>${dmarcResultBadge(s.spf)}</td><td>${dmarcResultBadge(s.dkim)}</td><td>${escapeHtml({ none: "zugestellt", quarantine: "Spam-Ordner", reject: "abgelehnt" }[s.disposition] || s.disposition || "—")}</td></tr>`
          )
          .join("")}
      </tbody></table></div>
      <p class="muted">Eigene Versanddienste (Newsletter, CRM, Kopierer) hier in SPF bzw. DKIM aufnehmen; unbekannte Absender deuten auf Fälschung hin.</p>`
  }`;
}

function monitorMetaHtml(m, isAdmin) {
  const meta = m.state.lastMeta;
  if (!meta) return "";
  let inner = "";
  if (m.kind === "blacklist") inner = blacklistMetaHtml(meta);
  else if (m.kind === "domain") inner = domainMetaHtml(meta);
  else if (m.kind === "emailsec") inner = emailsecMetaHtml(meta);
  else if (m.kind === "dnsdrift") inner = dnsdriftMetaHtml(meta, isAdmin);
  else if (m.kind === "smtp") inner = smtpMetaHtml(meta);
  else if (m.kind === "dmarc") inner = dmarcMetaHtml(meta);
  if (!inner) return "";
  return `<h3 class="mt-4">Letztes Ergebnis</h3>${inner}`;
}

async function openMonitorDetail(id) {
  const m = await api(`/api/monitors/${id}`);
  const overlay = openDialog(`
    <h2>${escapeHtml(m.name)}</h2>
    <p>${monitorStateBadge(m)} <span class="muted">${escapeHtml(m.state.lastDetail || "")}</span></p>
    <div class="table-wrap mt-3 mb-3 mx-0">${sparklineSvg(m.recentChecks)}</div>
    <dl class="facts">
      <div><dt>Letzte erfolgreiche Prüfung</dt><dd${m.state.lastOkAt ? "" : ' class="is-empty"'}>${m.state.lastOkAt ? escapeHtml(fmtDate(m.state.lastOkAt)) : "nicht bekannt"}</dd></div>
      <div><dt>Zuständig</dt><dd${m.ownerName ? "" : ' class="is-empty"'}>${m.ownerName ? escapeHtml(m.ownerName) : "nicht zugewiesen"}</dd></div>
      <div><dt>Ticket</dt><dd${m.ticketRef ? "" : ' class="is-empty"'}>${m.ticketRef ? ticketRefHtml(m.ticketRef, m.ticketUrl) : "nicht verknüpft"} <span class="muted">· ${escapeHtml(ticketModeText(m))}</span></dd></div>
      <div><dt>Kundenportal</dt><dd${m.portalVisible ? "" : ' class="is-empty"'}>${m.portalVisible ? `✓ sichtbar als „${escapeHtml(m.portalName || m.name)}“` : "nicht sichtbar"}</dd></div>
      <div><dt>Verfügbarkeit 24 h</dt><dd>${fmtPct(m.availability.h24)}</dd></div>
      <div><dt>Verfügbarkeit 7 Tage</dt><dd>${fmtPct(m.availability.d7)}</dd></div>
      <div><dt>Verfügbarkeit 30 Tage</dt><dd>${fmtPct(m.availability.d30)}</dd></div>
      <div><dt>Verfügbarkeit 90 Tage</dt><dd>${fmtPct(m.availability.d90)}</dd></div>
    </dl>
    ${monitorMetaHtml(m, can("status.monitore"))}
    <h3 class="mt-4">Letzte Vorfälle</h3>
    ${
      m.incidents.length === 0
        ? `<p class="muted">Keine bekannten Ausfälle.</p>`
        : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Vorfälle dieses Monitors</caption><thead><tr><th scope="col">Beginn</th><th scope="col">Ende</th><th scope="col">Ursache</th></tr></thead><tbody>
        ${m.incidents.map((i) => `<tr><td class="mono">${fmtDate(i.startedAt)}</td><td class="mono">${i.resolvedAt ? fmtDate(i.resolvedAt) : "andauernd"}</td><td>${escapeHtml(i.cause || "—")}</td></tr>`).join("")}
      </tbody></table></div>`
    }
    <div class="actions">
      ${moreMenuHtml(
        [
          can("status.quittieren") ? menuItemHtml("Ticket verknüpfen", `id="md-ticket"`) : "",
          !m.locked && can("status.monitore") ? menuItemHtml(m.active ? "Pausieren" : "Fortsetzen", `id="md-toggle" data-perm="status.monitore"`) : "",
          !m.locked && can("status.monitore") ? menuItemHtml("Löschen", `id="md-delete" data-perm="status.monitore"`, { danger: true }) : "",
        ],
        "md-more",
        "Weitere Aktionen zu diesem Monitor"
      )}
      <button type="button" class="btn btn-ghost" id="md-close">Schließen</button>
      ${!m.locked && can("status.monitore") ? `<button type="button" class="btn btn-primary" id="md-edit" data-perm="status.monitore">Bearbeiten</button>` : ""}
    </div>
  `);
  overlay.querySelector("#md-close").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#md-ticket")?.addEventListener("click", () => {
    overlay.remove();
    openTicketRefDialog(m);
  });
  const rebaselineBtn = overlay.querySelector("#md-rebaseline");
  if (rebaselineBtn) {
    rebaselineBtn.addEventListener("click", async () => {
      const resultEl = overlay.querySelector("#md-rebaseline-result");
      rebaselineBtn.disabled = true;
      resultEl.textContent = "Erfasse neue Basis...";
      resultEl.className = "muted";
      try {
        const data = await api(`/api/monitors/${m.id}/rebaseline`, { method: "POST" });
        resultEl.textContent = `Neue Basis vom ${fmtDate(data.baselineAt)} übernommen.`;
        resultEl.className = "flash";
        overlay.remove();
        render();
      } catch (err) {
        resultEl.textContent = "Fehlgeschlagen: " + err.message;
        resultEl.className = "flash-error";
        announceError("Fehlgeschlagen: " + err.message);
        rebaselineBtn.disabled = false;
      }
    });
  }
  if (!m.locked && can("status.monitore")) {
    overlay.querySelector("#md-edit").addEventListener("click", () => { overlay.remove(); openMonitorDialog(m); });
    overlay.querySelector("#md-toggle").addEventListener("click", async () => {
      await api(`/api/monitors/${m.id}`, { method: "PUT", body: { name: m.name, customerId: m.customerId, target: m.target, config: m.config, intervalSeconds: m.intervalSeconds, retriesBeforeDown: m.retriesBeforeDown, active: !m.active } });
      overlay.remove();
      render();
    });
    overlay.querySelector("#md-delete").addEventListener("click", async () => {
      if (!(await confirmDialog(`„${m.name}“ wirklich löschen?`))) return;
      await api(`/api/monitors/${m.id}`, { method: "DELETE" });
      overlay.remove();
      render();
    });
  }
}

// Ticketbezug ist bewusst Handarbeit: „Ticket anlegen" öffnet das Service-Desk-Formular in einem
// neuen Tab, und die dort entstandene Nummer bzw. URL wird hier eingetragen. status legt kein
// Ticket an und rät auch keine Nummer.
function openTicketRefDialog(m) {
  const overlay = openDialog(`
    <h2>Ticket verknüpfen</h2>
    <p class="muted">Nummer oder Adresse des Tickets zu „${escapeHtml(m.name)}".${m.ticketRef ? " Leer speichern entfernt die Verknüpfung." : ""}</p>
    <form id="ticket-form" class="field-group">
      ${field(`<label for="ticket-ref">Ticket</label>`, `<input id="ticket-ref" maxlength="200" value="${escapeHtml(m.ticketRef || "")}" placeholder="T-1042">`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="ticket-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#ticket-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#ticket-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const ref = overlay.querySelector("#ticket-ref");
    // Ohne bestehende Verknüpfung gibt es nichts zu entfernen: ein leeres Feld ist dann ein Fehler, kein stilles Speichern.
    if (!ref.value.trim() && !m.ticketRef) {
      stackDialog.fieldError(overlay, "Bitte eine Ticketnummer oder -adresse eintragen.", ref);
      return;
    }
    try {
      await api(`/api/monitors/${m.id}/link-ticket`, { method: "POST", body: { ticketRef: overlay.querySelector("#ticket-ref").value } });
      overlay.remove();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Heartbeats ------------------------------------------------------------------------------
// Dauer in Minuten lesbar („3 Tage“ statt „4320 min“), Formatierer aus shared/dialog.js.
function fmtDurationSec(sec) {
  const min = Math.round((Number(sec) || 0) / 60);
  return window.stackText && min > 0 ? window.stackText.duration(min) : `${min} Min.`;
}

// „Letztes Signal“ als Text: vor dem ersten Signal „noch kein Signal“, sonst der Satz aus dem Zustand (letztes Signal vor 5 h, überfällig …).
function heartbeatSignalText(m) {
  return awaitingFirstSignal(m) ? `<span class="muted">noch kein Signal</span>` : escapeHtml(m.state.lastDetail || "noch kein Signal");
}

async function renderHeartbeats() {
  await loadCustomers();
  // Eine Abfrage für beide Gruppen: Signalgeber der Kunden (bearbeitbar) und die vom Stack selbst bedienten
  // (gesperrt, nur lesbar). Die Übersicht zählt beide; der Reiter zeigt sie getrennt, damit die Zahlen aufgehen.
  const data = await api("/api/monitors?kind=heartbeat");
  const own = data.monitors.filter((m) => !m.locked);
  const stackOwn = data.monitors.filter((m) => m.locked);
  view.innerHTML = `
    <div id="hb-body"></div>
    <div id="hb-stack"></div>
  `;
  if (activeTab === "heartbeats") setHeaderAction(can("status.monitore") ? { label: "Heartbeat anlegen", onClick: () => openHeartbeatDialog(null) } : null);
  const body = document.getElementById("hb-body");
  if (own.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Keine Heartbeats</h2><p>Für Backup-Jobs, Cron-Skripte oder Agenten, die sich selbst melden sollen.</p>${can("status.monitore") ? `<button type="button" class="btn btn-secondary" id="heartbeat-new-empty">Heartbeat anlegen</button>` : ""}</div>`;
    document.getElementById("heartbeat-new-empty")?.addEventListener("click", () => openHeartbeatDialog(null));
  } else {
    const mayEdit = can("status.monitore");
    body.innerHTML = `<div class="table-wrap"><table class="data-table is-cards">
    <caption class="sr-only">Heartbeat-Monitore</caption>
    <thead><tr><th scope="col">Name</th><th scope="col">Kunde</th><th scope="col">Zustand</th><th scope="col">Letztes Signal</th><th scope="col">Erwartet alle</th><th scope="col">Kulanz</th>${mayEdit ? `<th scope="col"><span class="sr-only">Aktionen</span></th>` : ""}</tr></thead>
    <tbody>${own
      .map(
        (m) => `<tr>
      <th scope="row" data-label="Name">${escapeHtml(m.name)}</th>
      <td data-label="Kunde">${escapeHtml(customerName(m.customerId) || "—")}</td>
      <td data-label="Zustand">${monitorStateBadge(m)}</td>
      <td data-label="Letztes Signal">${heartbeatSignalText(m)}</td>
      <td data-label="Erwartet alle">${escapeHtml(fmtDurationSec(m.config.heartbeatIntervalSec))}</td>
      <td data-label="Kulanz">${escapeHtml(fmtDurationSec(m.config.heartbeatGraceSec))}</td>
      ${mayEdit ? `<td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${m.name}`) : ""}<div data-row-actions hidden><button type="button" class="btn btn-sm hb-url-btn" data-id="${m.id}">URL / Snippets</button><button type="button" class="btn btn-sm btn-danger hb-delete-btn" data-id="${m.id}" data-name="${escapeHtml(m.name)}">Löschen</button></div></td>` : ""}
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
    body.querySelectorAll(".hb-url-btn").forEach((btn) => btn.addEventListener("click", () => openHeartbeatUrlDialog(Number(btn.dataset.id))));
    body.querySelectorAll(".hb-delete-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!(await confirmDialog(`Heartbeat „${btn.dataset.name || ""}“ wirklich löschen?`))) return;
        try {
          await api(`/api/monitors/${btn.dataset.id}`, { method: "DELETE" });
        } catch (err) {
          stackDialog.error(err.message);
          return;
        }
        renderHeartbeats();
      })
    );
  }
  if (stackOwn.length > 0) {
    document.getElementById("hb-stack").innerHTML = `<section class="mt-6" aria-labelledby="hb-stack-h">
      <h2 id="hb-stack-h">Stackinterne Signalgeber <span class="muted">(${stackOwn.length}, nur lesbar)</span></h2>
      <p class="muted">Vom Stack selbst bediente Signalgeber, etwa die Läufe von Backup und Restore-Test auf dem Server. Sie zählen in der Übersicht mit, lassen sich hier aber nicht ändern.</p>
      <div class="table-wrap"><table class="data-table is-cards">
        <caption class="sr-only">Stackinterne Signalgeber</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Zustand</th><th scope="col">Letztes Signal</th><th scope="col">Erwartet alle</th><th scope="col">Kulanz</th></tr></thead>
        <tbody>${stackOwn
          .map(
            (m) => `<tr>
          <th scope="row" data-label="Name">${escapeHtml(m.name)}</th>
          <td data-label="Zustand">${monitorStateBadge(m)}</td>
          <td data-label="Letztes Signal">${heartbeatSignalText(m)}</td>
          <td data-label="Erwartet alle">${escapeHtml(fmtDurationSec(m.config.heartbeatIntervalSec))}</td>
          <td data-label="Kulanz">${escapeHtml(fmtDurationSec(m.config.heartbeatGraceSec))}</td>
        </tr>`
          )
          .join("")}</tbody>
      </table></div>
    </section>`;
  }
}

function openHeartbeatDialog() {
  const overlay = openDialog(`
    <h2>Neuer Heartbeat</h2>
    <form id="hb-form" class="field-group">
      ${field(`<label for="hb-name">Name</label>`, `<input id="hb-name" required placeholder="Backup Kunde XY">`)}
      ${field(`<label for="hb-customer">Kunde</label>`, `<select id="hb-customer">${customerOptionsHtml(null)}</select>`)}
      ${field(`<label for="hb-interval">Erwartet alle (Minuten)</label>`, `<input id="hb-interval" type="number" min="1" value="1440">`)}
      ${field(`<label for="hb-grace">Kulanz (Minuten)</label>`, `<input id="hb-grace" type="number" min="1" value="60">`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="hb-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  overlay.querySelector("#hb-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#hb-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = {
      name: document.getElementById("hb-name").value,
      customerId: document.getElementById("hb-customer").value || null,
      kind: "heartbeat",
      config: { heartbeatIntervalSec: Number(document.getElementById("hb-interval").value) * 60, heartbeatGraceSec: Number(document.getElementById("hb-grace").value) * 60 },
    };
    const created = await api("/api/monitors", { method: "POST", body });
    overlay.remove();
    await renderHeartbeats();
    openHeartbeatUrlDialog(created.id);
  });
}

async function openHeartbeatUrlDialog(id) {
  const data = await api(`/api/monitors/${id}/heartbeat-url`);
  // Die Beispiele zeigen die Adresse (mit dem geheimen Token) nicht im Klartext; „Mit Adresse kopieren"
  // legt das vollständige Beispiel in die Zwischenablage (Durchklick 2026-12-08).
  const shown = (text) => escapeHtml(String(text || "").split(data.url).join("‹Heartbeat-Adresse›"));
  const snippet = (key, label, cls) => `
    <label class="${cls}">${label}</label>
    <pre class="mono pre-box">${shown(data.snippets[key])}</pre>
    <div class="cluster"><button type="button" class="btn btn-sm" data-snippet="${key}">Mit Adresse kopieren</button></div>`;
  const overlay = openDialog(`
    <h2>Heartbeat-Adresse</h2>
    <p class="muted">Diese Adresse muss der Job/Cron/Agent regelmäßig aufrufen. Das Token ist geheim — wie ein Passwort behandeln.</p>
    ${maskedFieldHtml("hb-url-field", data.url, "Heartbeat-Adresse")}
    ${snippet("bash", "bash / cron", "mt-3")}
    ${snippet("powershell", "PowerShell", "")}
    <div class="actions"><button type="button" class="btn btn-primary" id="hb-url-close">Schließen</button></div>
  `);
  wireMaskedFields(overlay);
  overlay.querySelectorAll("[data-snippet]").forEach((btn) => {
    btn.addEventListener("click", () => stackCopy(btn, data.snippets[btn.dataset.snippet] || ""));
  });
  overlay.querySelector("#hb-url-close").addEventListener("click", () => overlay.remove());
}

// Ticketbezug: automatisch gemeldete Tickets haben einen Link (gleicher Tab, Playbook 7a), von Hand
// eingetragene nur den Text.
// Kundenname mit Kundennummer als Kennung (ID-R2): „K-1006 – Musterbau GmbH“.
function customerNameHtml(c) {
  return c.number ? `${window.stackFormat.ident(c.number)} – ${escapeHtml(c.name)}` : escapeHtml(c.name);
}
function ticketRefHtml(ref, url) {
  // Von Hand eingetragen darf auch eine Adresse oder ein Satz stehen: nur echte Nummern („T-1042“) sind Kennungen.
  const shown = /^[A-Za-z]{1,4}-\d+$/.test(String(ref).trim()) ? window.stackFormat.ident(ref) : escapeHtml(ref);
  return url && /^https?:\/\//.test(url) ? `<a href="${escapeHtml(url)}">${shown}</a>` : shown;
}

// --- Alarme ----------------------------------------------------------------------------------
// `alert_log.kind` trägt seit der Ops-Console-Runde nicht mehr nur gesendete Alarme, sondern auch
// die Bedienhandlungen an einer Alarmkarte — deshalb hier Klartext statt der rohen Schlüssel.
const LOG_KIND_LABELS = {
  down: "Störung gemeldet",
  up: "Entwarnung gemeldet",
  suppressed: "Alarm unterdrückt (Folge)",
  consequence_released: "Folge aufgehoben — Alarm nachgeholt",
  warn: "Warnung gemeldet",
  escalation: "Eskalationserinnerung",
  test: "Testalarm",
  ack: "Quittiert",
  unack: "Quittierung aufgehoben",
  assign: "Zuständigkeit geändert",
  escalate: "Eskaliert",
  ticket: "Ticketbezug geändert",
  ticket_auto: "Ticket (automatisch)",
  deleted: "Monitor gelöscht",
};

async function renderAlerts() {
  const [channels, rules, log, monitorsData] = await Promise.all([
    api("/api/alert-channels"), api("/api/alert-rules"), api("/api/alert-log"), api("/api/monitors?locked=false&summary=0"),
  ]);
  const monitors = monitorsData.monitors;
  view.innerHTML = `
    <section class="card">
      <div class="toolbar"><h2 class="m-0">Kanäle</h2><span class="spacer"></span><a class="btn btn-ghost btn-sm" href="${escapeHtml(settingsChannelsHref())}">Kanäle verwalten ↗</a></div>
      <p class="muted">Kanäle (Teams, Slack, Discord, ntfy, E-Mail …) pflegt Einstellungen › Kanäle für den ganzen Stack. Hier wählen die Regeln nur aus.</p>
      ${channels.central ? "" : `<p class="callout callout-warn">! ${escapeHtml(channels.error || "Einstellungen nicht erreichbar")} Bestehende Regeln senden weiter.</p>`}
      ${
        channels.channels.length === 0
          ? `<p class="muted">Noch kein Kanal in den Einstellungen.</p>`
          : `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Kanäle aus den Einstellungen</caption><thead><tr><th scope="col">Name</th><th scope="col">Art</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead><tbody>
        ${channels.channels
          .map(
            (c) => `<tr>
          <th scope="row" data-label="Name">${escapeHtml(c.name)}${c.hint ? `<div class="small muted">${escapeHtml(c.hint)}</div>` : ""}</th>
          <td data-label="Art">${escapeHtml(c.typeLabel || c.type)}</td>
          <td data-label="Zustand">${c.active ? okText("aktiv") : signed("–", "abgeschaltet", "")}</td>
          <td data-label="Aktion"><button class="btn btn-secondary btn-sm ch-test-btn" data-perm="status.alarmregeln" data-id="${escapeHtml(c.id)}">Test</button></td>
        </tr>`
          )
          .join("")}
      </tbody></table></div>`
      }
      ${channels.legacy && channels.legacy.length ? `<p class="small muted">${channels.legacy.length} ältere Kanäle von hier werden übernommen, sobald die Einstellungen erreichbar sind; bis dahin senden sie selbst.</p>` : ""}
    </section>
    <section class="card mt-5">
      <div class="toolbar mb-2"><h2 class="m-0">Regeln</h2></div>
      ${
        rules.rules.length === 0
          ? `<p class="muted">Noch keine Alarmregel — ohne Regel wird kein Kanal benachrichtigt.</p>`
          : `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Alarmregeln</caption><thead><tr><th scope="col">Monitor</th><th scope="col">Kanal</th><th scope="col">Eskalation</th><th scope="col">Wiederholung</th>${can("status.alarmregeln") ? `<th scope="col"><span class="sr-only">Aktionen</span></th>` : ""}</tr></thead><tbody>
        ${rules.rules
          .map((r) => {
            const monitor = monitors.find((m) => m.id === r.monitorId);
            return `<tr><th scope="row" data-label="Monitor">${monitor ? escapeHtml(monitor.name) : "Alle Monitore"}</th><td data-label="Kanal">${r.channelName ? escapeHtml(r.channelName) : "—"}</td><td data-label="Eskalation">${r.escalateAfterMinutes ? escapeHtml(fmtDurationSec(r.escalateAfterMinutes * 60)) : "—"}</td><td data-label="Wiederholung">${r.repeatMinutes ? escapeHtml(fmtDurationSec(r.repeatMinutes * 60)) : "—"}</td>${can("status.alarmregeln") ? `<td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für die Regel zu ${monitor ? monitor.name : "allen Monitoren"}`) : ""}<div data-row-actions hidden><button type="button" class="btn btn-sm rule-edit-btn" data-id="${r.id}">Bearbeiten</button><button type="button" class="btn btn-sm btn-danger rule-delete-btn" data-id="${r.id}">Löschen</button></div></td>` : ""}</tr>`;
          })
          .join("")}
      </tbody></table></div>`
      }
    </section>
    <section class="card mt-5">
      <h2>Änderungslog</h2>
      <p class="muted">Gesendete Alarme und Bedienhandlungen an Alarmen (Quittieren, Zuweisen, Eskalieren, Ticketbezug).</p>
      <details class="fold">
      <summary>${log.log.length === 0 ? "Noch keine Einträge" : `Letzte ${Math.min(log.log.length, 50)} Einträge anzeigen`}</summary>
      <div class="fold-body">
      ${
        log.log.length === 0
          ? `<p class="muted">Noch keine Alarme ausgelöst und nichts bearbeitet.</p>`
          : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Änderungslog: gesendete Alarme und Bedienhandlungen</caption><thead><tr><th scope="col">Zeit</th><th scope="col">Art</th><th scope="col">Erfolg</th><th scope="col">Details</th></tr></thead><tbody>
        ${log.log
          .slice(0, 50)
          .map(
            (l) => `<tr><td class="mono">${fmtDate(l.ts)}</td><td>${escapeHtml(LOG_KIND_LABELS[l.kind] || l.kind)}</td><td>${l.success ? signed("✓", "erfolgreich", "st-ok") : signed("✕", "fehlgeschlagen", "st-crit")}</td><td>${escapeHtml(l.detail || "")}</td></tr>`
          )
          .join("")}
      </tbody></table></div>`
      }
      </div>
      </details>
    </section>
  `;
  view.querySelectorAll(".ch-test-btn").forEach((btn) =>
    btn.addEventListener("click", async () => {
      btn.textContent = "…";
      try {
        await api(`/api/alert-channels/${encodeURIComponent(btn.dataset.id)}/test`, { method: "POST" });
        btn.textContent = "✓ gesendet";
      } catch (err) {
        btn.textContent = "Fehlgeschlagen";
      }
      setTimeout(() => (btn.textContent = "Test"), 2000);
    })
  );
  if (can("status.alarmregeln")) {
    view.querySelectorAll(".rule-delete-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!(await confirmDialog("Alarmregel löschen? Der Kanal wird für diese Monitore dann nicht mehr benachrichtigt."))) return;
        try {
          await api(`/api/alert-rules/${btn.dataset.id}`, { method: "DELETE" });
          renderAlerts();
        } catch (err) {
          announceError(err.message);
        }
      })
    );
    view.querySelectorAll(".rule-edit-btn").forEach((btn) =>
      btn.addEventListener("click", () => openRuleDialog(monitors, channels.channels, rules.rules.find((r) => String(r.id) === btn.dataset.id)))
    );
  }
  if (activeTab === "alerts") {
    setHeaderAction(
      can("status.alarmregeln") && channels.channels.length > 0
        ? { label: "Alarmregel anlegen", onClick: () => openRuleDialog(monitors, channels.channels) }
        : null
    );
  }
}

// Einstellungen › Kanäle (settings, gleicher Tab wie alle Links in andere Apps).
function settingsChannelsHref() {
  return window.stack && typeof window.stack.url === "function" ? `${window.stack.url("settings")}/#/chat` : "#";
}

// Anlegen und Bearbeiten (PUT) im selben Dialog. Quittierte Alarme und Alarme im Wartungsfenster
// werden weder wiederholt noch eskaliert — das steht als Hinweis im Formular.
function openRuleDialog(monitors, channels, rule = null) {
  const sel = (a, b) => (a != null && String(a) === String(b) ? " selected" : "");
  const overlay = openDialog(`
    <h2>${rule ? "Alarmregel bearbeiten" : "Neue Alarmregel"}</h2>
    <form id="rule-form" class="field-group">
      ${field(`<label for="rule-monitor">Monitor</label>`, `<select id="rule-monitor"><option value="">Alle Monitore</option>${monitors.map((m) => `<option value="${m.id}"${sel(rule && rule.monitorId, m.id)}>${escapeHtml(m.name)}</option>`).join("")}</select>`)}
      ${field(`<label for="rule-channel">Kanal</label>`, `<select id="rule-channel">${channels.map((c) => `<option value="${c.id}"${sel(rule && rule.channelId, c.id)}>${escapeHtml(c.name)}</option>`).join("")}</select>`)}
      ${field(`<label for="rule-escalate">Eskalation nach (Minuten, optional)</label>`, `<input id="rule-escalate" type="number" min="1" max="10080" step="1" value="${rule && rule.escalateAfterMinutes ? rule.escalateAfterMinutes : ""}">`)}
      ${field(`<label for="rule-repeat">Wiederholung alle (Minuten, optional)</label>`, `<input id="rule-repeat" type="number" min="1" max="10080" step="1" value="${rule && rule.repeatMinutes ? rule.repeatMinutes : ""}">`)}
      <p class="muted">Quittierte Alarme und Alarme im Wartungsfenster werden weder wiederholt noch eskaliert.</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rule-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${rule ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `);
  overlay.querySelector("#rule-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#rule-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = {
      monitorId: document.getElementById("rule-monitor").value || null,
      channelId: document.getElementById("rule-channel").value,
      escalateAfterMinutes: document.getElementById("rule-escalate").value ? Number(document.getElementById("rule-escalate").value) : null,
      repeatMinutes: document.getElementById("rule-repeat").value ? Number(document.getElementById("rule-repeat").value) : null,
    };
    try {
      if (rule) await api(`/api/alert-rules/${rule.id}`, { method: "PUT", body });
      else await api("/api/alert-rules", { method: "POST", body });
      overlay.remove();
      renderAlerts();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Wartung & Störungen ----------------------------------------------------------------------
const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const INCIDENT_STATUS_LABELS = { investigating: "Wird untersucht", identified: "Ursache erkannt", monitoring: "Wird beobachtet", resolved: "Behoben" };

async function renderMaintenance() {
  await loadCustomers();
  const [windows, incidents, monitorsData] = await Promise.all([api("/api/maintenance"), api("/api/incidents/manual"), api("/api/monitors?locked=false&summary=0")]);
  view.innerHTML = `
    <section class="card">
      <div class="toolbar"><h2 class="m-0">Wartungsfenster</h2></div>
      ${
        windows.windows.length === 0
          ? `<p class="muted">Keine Wartungsfenster eingerichtet.</p>`
          : `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Wartungsfenster</caption><thead><tr><th scope="col">Titel</th><th scope="col">Art</th><th scope="col">Wann</th><th scope="col">Aktiv jetzt</th>${can("status.wartung") ? `<th scope="col"><span class="sr-only">Aktionen</span></th>` : ""}</tr></thead><tbody>
        ${windows.windows
          .map(
            (w) => `<tr>
          <th scope="row" data-label="Titel">${escapeHtml(w.title)}</th>
          <td data-label="Art">${w.kind === "once" ? "Einmalig" : "Wöchentlich"}</td>
          <td data-label="Wann">${w.kind === "once" ? `${fmtDate(w.startTs)} – ${fmtDate(w.endTs)}` : `${WEEKDAYS[w.weekday]}, ${String(Math.floor(w.startMinute / 60)).padStart(2, "0")}:${String(w.startMinute % 60).padStart(2, "0")} (${escapeHtml(fmtDurationSec(w.durationMinutes * 60))}) · ${escapeHtml(w.tz)}`}</td>
          <td data-label="Aktiv jetzt">${w.active ? `<span class="badge badge-info">läuft</span>` : `<span class="muted">—</span>`}</td>
          ${can("status.wartung") ? `<td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${w.title}`) : ""}<div data-row-actions hidden>${
            w.kind === "weekly" && w.tz === "UTC"
              ? `<button type="button" class="btn btn-sm win-localize-btn" data-id="${w.id}" title="Wochentag, Uhrzeit und Dauer bleiben gleich -- sie gelten ab jetzt als Ortszeit (Europe/Berlin) statt UTC.">Auf Ortszeit umstellen</button>`
              : ""
          }<button type="button" class="btn btn-sm btn-danger win-delete-btn" data-id="${w.id}">Löschen</button></div></td>` : ""}
        </tr>`
          )
          .join("")}
      </tbody></table></div>`
      }
    </section>
    <section class="card mt-5">
      <div class="toolbar"><h2 class="m-0">Störungsmeldungen</h2></div>
      ${
        incidents.incidents.length === 0
          ? `<p class="muted">Keine Störungsmeldungen.</p>`
          : incidents.incidents
              .map(
                (i) => `<div class="card card-sm mb-3">
          <div class="toolbar"><strong>${escapeHtml(i.title)}</strong>${i.status === "resolved" ? okText(INCIDENT_STATUS_LABELS.resolved) : `<span class="badge st-warn">${escapeHtml(INCIDENT_STATUS_LABELS[i.status] || i.status)}</span>`}<span class="muted">${escapeHtml(customerName(i.customerId) || "")}</span><span class="spacer"></span>${can("status.wartung") && i.status !== "resolved" ? `<button class="btn btn-sm inc-update-btn" data-id="${i.id}">Update hinzufügen</button>` : ""}</div>
          <div class="stack-sm mt-2">${i.updates.map((u) => `<div class="muted mono text-xs">${fmtDate(u.ts)} — ${escapeHtml(INCIDENT_STATUS_LABELS[u.status] || u.status)}${u.message ? ": " + escapeHtml(u.message) : ""}</div>`).join("")}</div>
        </div>`
              )
              .join("")
      }
    </section>
  `;
  if (can("status.wartung")) {
    // Anlegen steht im Kopf: Wartungsfenster als Hauptaktion, Störungsmeldung daneben (vorher zwei Primärknöpfe in den Karten).
    if (activeTab === "maintenance") {
      setHeaderAction({ label: "Wartungsfenster anlegen", onClick: () => openWindowDialog(monitorsData.monitors) }, { label: "Störung melden", onClick: () => openIncidentDialog() });
    }
    view.querySelectorAll(".win-delete-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!(await confirmDialog("Wartungsfenster löschen? Störungen in diesem Zeitraum lösen danach wieder Alarme aus."))) return;
        try {
          await api(`/api/maintenance/${btn.dataset.id}`, { method: "DELETE" });
          renderMaintenance();
        } catch (err) {
          announceError(err.message);
        }
      })
    );
    view.querySelectorAll(".win-localize-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!(await confirmDialog("Wochentag, Uhrzeit und Dauer bleiben unverändert -- sie gelten ab jetzt als Ortszeit (Europe/Berlin) statt UTC. Fortfahren?"))) return;
        try {
          await api(`/api/maintenance/${btn.dataset.id}/localize`, { method: "POST" });
          renderMaintenance();
        } catch (err) {
          announceError(err.message);
        }
      })
    );
    view.querySelectorAll(".inc-update-btn").forEach((btn) => btn.addEventListener("click", () => openIncidentUpdateDialog(Number(btn.dataset.id))));
  }
}

function openWindowDialog(monitors) {
  const overlay = openDialog(`
    <h2>Neues Wartungsfenster</h2>
    <form id="win-form" class="field-group">
      ${field(`<label for="win-title">Titel</label>`, `<input id="win-title" required placeholder="Firmware-Update Firewall">`)}
      ${field(`<label for="win-customer">Kunde (optional)</label>`, `<select id="win-customer">${customerOptionsHtml(null)}</select><p class="hint">Ohne Kunde gilt das Fenster nur für den gewählten Monitor; ohne Kunde und ohne Monitor für alle Monitore aller Kunden.</p>`)}
      ${field(
        `<label for="win-monitor">Monitor (optional, sonst ganzer Kunde)</label>`,
        `<select id="win-monitor"><option value="">— alle Monitore des Kunden —</option>${monitors.map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join("")}</select>`
      )}
      ${field(`<label for="win-kind">Art</label>`, `<select id="win-kind"><option value="once">Einmalig</option><option value="weekly">Wöchentlich</option></select>`)}
      <div id="win-kind-fields" class="field-row"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="win-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  const kindSelect = overlay.querySelector("#win-kind");
  const fieldsEl = overlay.querySelector("#win-kind-fields");
  function refresh() {
    if (kindSelect.value === "once") {
      fieldsEl.innerHTML =
        field(`<label for="win-start">Beginn</label>`, `<input id="win-start" type="datetime-local" required>`) +
        field(`<label for="win-end">Ende</label>`, `<input id="win-end" type="datetime-local" required>`);
    } else {
      fieldsEl.innerHTML =
        field(`<label for="win-weekday">Wochentag</label>`, `<select id="win-weekday">${WEEKDAYS.map((d, i) => `<option value="${i}">${d}</option>`).join("")}</select>`) +
        field(`<label for="win-time">Beginn (Ortszeit Deutschland)</label>`, `<input id="win-time" type="time" required value="02:00">`) +
        field(`<label for="win-duration">Dauer (Minuten)</label>`, `<input id="win-duration" type="number" min="1" required value="60">`);
    }
  }
  refresh();
  kindSelect.addEventListener("change", refresh);
  overlay.querySelector("#win-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#win-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = { title: document.getElementById("win-title").value, customerId: document.getElementById("win-customer").value || null, monitorId: document.getElementById("win-monitor").value || null, kind: kindSelect.value };
    if (kindSelect.value === "once") {
      body.startTs = new Date(document.getElementById("win-start").value).getTime();
      body.endTs = new Date(document.getElementById("win-end").value).getTime();
    } else {
      body.weekday = Number(document.getElementById("win-weekday").value);
      const [h, min] = document.getElementById("win-time").value.split(":").map(Number);
      body.startMinute = h * 60 + min;
      body.durationMinutes = Number(document.getElementById("win-duration").value);
      body.tz = "Europe/Berlin";
    }
    // Ohne Kunde und Monitor gilt das Fenster für alle: das nicht versehentlich anlegen.
    if (!body.customerId && !body.monitorId && !(await stackDialog.confirm("Ohne Kunde und ohne Monitor gilt dieses Wartungsfenster für alle Monitore aller Kunden. Trotzdem anlegen?", { title: "Fenster für alle anlegen", confirmLabel: "Anlegen", danger: false }))) return;
    try {
      await api("/api/maintenance", { method: "POST", body });
      overlay.remove();
      renderMaintenance();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

function openIncidentDialog() {
  const overlay = openDialog(`
    <h2>Störung melden</h2>
    <form id="inc-form" class="field-group">
      ${field(`<label for="inc-title">Titel</label>`, `<input id="inc-title" required placeholder="Internetausfall Kunde XY">`)}
      ${field(`<label for="inc-customer">Kunde</label>`, `<select id="inc-customer">${customerOptionsHtml(null)}</select>`)}
      ${field(`<label for="inc-status">Status</label>`, `<select id="inc-status">${Object.entries(INCIDENT_STATUS_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>`)}
      ${field(`<label for="inc-message">Beschreibung</label>`, `<textarea id="inc-message" rows="3"></textarea>`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="inc-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Melden</button>
      </div>
    </form>
  `);
  overlay.querySelector("#inc-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#inc-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = { title: document.getElementById("inc-title").value, customerId: document.getElementById("inc-customer").value || null, status: document.getElementById("inc-status").value, message: document.getElementById("inc-message").value || null };
    await api("/api/incidents/manual", { method: "POST", body });
    overlay.remove();
    renderMaintenance();
  });
}

function openIncidentUpdateDialog(id) {
  const overlay = openDialog(`
    <h2>Update hinzufügen</h2>
    <form id="incu-form" class="field-group">
      ${field(`<label for="incu-status">Status</label>`, `<select id="incu-status">${Object.entries(INCIDENT_STATUS_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>`)}
      ${field(`<label for="incu-message">Nachricht</label>`, `<textarea id="incu-message" rows="3"></textarea>`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="incu-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#incu-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#incu-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = { status: document.getElementById("incu-status").value, message: document.getElementById("incu-message").value || null };
    await api(`/api/incidents/manual/${id}/updates`, { method: "POST", body });
    overlay.remove();
    renderMaintenance();
  });
}

// --- Kunden-Seiten -----------------------------------------------------------------------------
async function renderPublicPages() {
  await loadCustomers();
  const [pages, monitorsData] = await Promise.all([api("/api/public-pages"), api("/api/monitors?summary=0")]);
  view.innerHTML = `<div id="pages-body"></div>`;
  // Locked monitors (this stack's own internal services, TLS-cert watches, the backup heartbeat)
  // never belong on a customer-facing page — offering them here would make it one accidental
  // checkbox away from exposing internal infrastructure to a customer.
  const selectableMonitors = monitorsData.monitors.filter((m) => !m.locked);
  // Die Anlegen-Aktion steht im Kopf (wie bei Monitoren und Heartbeats); der Leerzustand führt sie als Sekundärknopf.
  if (activeTab === "public") setHeaderAction(can("status.statusseiten") ? { label: "Kunden-Statusseite anlegen", onClick: () => openPageDialog(selectableMonitors) } : null);
  const body = document.getElementById("pages-body");
  if (pages.pages.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Keine Kunden-Statusseiten</h2><p>Eine öffentliche Seite zeigt nur freigegebene Monitore mit freundlichen Namen — ohne Anmeldung.</p>${can("status.statusseiten") ? `<button type="button" class="btn btn-secondary" id="page-new-empty">Kunden-Statusseite anlegen</button>` : ""}</div>`;
    document.getElementById("page-new-empty")?.addEventListener("click", () => openPageDialog(selectableMonitors));
    return;
  }
  body.innerHTML = pages.pages
    .map(
      (p) => `<div class="card card-sm mb-3" data-row-menu="page">
      <div class="toolbar"><strong>${escapeHtml(p.title)}</strong>${p.revoked ? `<span class="badge">widerrufen</span>` : okText("aktiv")}<span class="muted">${escapeHtml(customerName(p.customerId) || "")}</span><span class="spacer"></span>
        ${can("status.statusseiten") ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${p.title}`) : ""}<div data-row-actions hidden><button type="button" class="btn btn-sm page-logo-btn" data-id="${p.id}">Logo-Einstellungen</button><button type="button" class="btn btn-sm page-revoke-btn" data-id="${p.id}" data-revoked="${p.revoked}">${p.revoked ? "Wieder freigeben" : "Widerrufen"}</button><button type="button" class="btn btn-sm btn-danger page-delete-btn" data-id="${p.id}">Löschen</button></div>` : ""}
      </div>
      <div class="mt-2 mw-420">${maskedFieldHtml(`page-url-${p.id}`, p.url, `Adresse der Statusseite „${p.title}"`)}</div>
      <p class="muted mt-2">${p.monitors.length} Monitor(e) sichtbar · IT-Betrieb-Logo ${p.showOperatorLogo ? "an" : "aus"}</p>
    </div>`
    )
    .join("");
  wireMaskedFields(body);
  if (can("status.statusseiten")) {
    body.querySelectorAll(".page-logo-btn").forEach((btn) =>
      btn.addEventListener("click", () => openPageLogoDialog(pages.pages.find((p) => String(p.id) === btn.dataset.id)))
    );
    body.querySelectorAll(".page-revoke-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const revoking = btn.dataset.revoked !== "true";
        if (revoking && !(await stackDialog.confirm(
          "Diese Kunden-Statusseite widerrufen? Der Link ist sofort ungültig, Kunden sehen dann nur noch eine Fehlerseite. Du kannst sie jederzeit wieder freigeben.",
          { title: "Statusseite widerrufen", confirmLabel: "Widerrufen" }
        ))) return;
        try {
          await api(`/api/public-pages/${btn.dataset.id}`, { method: "PUT", body: { revoked: revoking } });
        } catch (err) {
          stackDialog.error(err.message || "Aktion fehlgeschlagen.");
          return;
        }
        renderPublicPages();
      })
    );
    body.querySelectorAll(".page-delete-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!(await confirmDialog("Seite wirklich löschen? Der Link funktioniert danach nicht mehr."))) return;
        await api(`/api/public-pages/${btn.dataset.id}`, { method: "DELETE" });
        renderPublicPages();
      })
    );
  }
}

function openPageDialog(monitors) {
  const overlay = openDialog(`
    <h2>Neue Kunden-Statusseite</h2>
    <form id="page-form" class="field-group">
      ${field(`<label for="page-title">Titel</label>`, `<input id="page-title" required placeholder="Status — Kunde XY">`)}
      ${field(`<label for="page-customer">Kunde</label>`, `<select id="page-customer">${customerOptionsHtml(null)}</select>`)}
      ${field(
        `<label>Sichtbare Monitore</label>`,
        `<div class="chips" id="page-monitor-chips">${monitors.map((m) => `<label class="chip"><input type="checkbox" value="${m.id}" class="mr-1">${escapeHtml(m.name)}</label>`).join("")}</div>`
      )}
      <label class="check"><input type="checkbox" id="page-operator-logo" checked> Logo des IT-Betriebs zeigen („betreut von …“)</label>
      <p class="muted">Nur Monitore dieses Kunden oder ohne Kunde (gemeinsame Infrastruktur) lassen sich zeigen.</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="page-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  overlay.querySelector("#page-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#page-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const monitorIds = [...overlay.querySelectorAll('#page-monitor-chips input:checked')].map((el) => Number(el.value));
    const body = {
      title: document.getElementById("page-title").value,
      customerId: document.getElementById("page-customer").value || null,
      monitorIds,
      showOperatorLogo: document.getElementById("page-operator-logo").checked,
    };
    try {
      await api("/api/public-pages", { method: "POST", body });
      overlay.remove();
      renderPublicPages();
    } catch (err) {
      // z. B. „Monitor gehört zu einem anderen Kunden als die Statusseite"
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// Kundenlogo selbst ist nicht abschaltbar (es zeigt sich nur, wenn im Kundenstamm eines
// hinterlegt ist) — hier lässt sich nur das Logo des IT-Betriebs je Seite an-/ausschalten.
function openPageLogoDialog(page) {
  if (!page) return;
  const overlay = openDialog(`
    <h2>Logo-Einstellungen — ${escapeHtml(page.title)}</h2>
    <form id="page-logo-form" class="field-group">
      <label class="check"><input type="checkbox" id="page-logo-operator" ${page.showOperatorLogo ? "checked" : ""}> Logo des IT-Betriebs zeigen („betreut von …“)</label>
      <p class="muted small">Das Kundenlogo selbst kommt automatisch aus dem Kundenstamm und ist immer zu sehen, sobald dort eines hinterlegt ist.</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="page-logo-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#page-logo-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#page-logo-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    await api(`/api/public-pages/${page.id}`, { method: "PUT", body: { showOperatorLogo: overlay.querySelector("#page-logo-operator").checked } });
    overlay.remove();
    renderPublicPages();
  });
}

// --- Berichte (SLA) -----------------------------------------------------------------------------
// Kalendermonat bzw. Kalenderquartal vor dem aktuellen, in Ortszeit — kein rollierender Zeitraum
// (Audit A6). `to` ist exklusiv: der Erste des Folgemonats, 00:00.
function slaPresetRange(preset, now = new Date()) {
  if (preset === "quarter") {
    const q = Math.floor(now.getMonth() / 3);
    return { from: new Date(now.getFullYear(), (q - 1) * 3, 1).getTime(), to: new Date(now.getFullYear(), q * 3, 1).getTime() };
  }
  return { from: new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), to: new Date(now.getFullYear(), now.getMonth(), 1).getTime() };
}
function slaPresetLabel(preset) {
  const { from } = slaPresetRange(preset);
  const d = new Date(from);
  return preset === "quarter" ? `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}` : d.toLocaleDateString("de-DE", { month: "long", year: "numeric" });
}

async function renderReports() {
  await loadCustomers();
  view.innerHTML = `
    <section class="card">
      <h2>SLA-Bericht</h2>
      <form id="sla-form" class="field-group">
        ${field(`<label for="sla-customer">Kunde</label>`, `<select id="sla-customer">${customerOptionsHtml(null)}</select>`)}
        ${field(
          `<label for="sla-preset">Zeitraum</label>`,
          `<select id="sla-preset"><option value="month">Letzter Kalendermonat (${escapeHtml(slaPresetLabel("month"))})</option><option value="quarter">Letztes Kalenderquartal (${escapeHtml(slaPresetLabel("quarter"))})</option><option value="custom">Frei wählen</option></select>`
        )}
        <div id="sla-custom-range" class="hidden">
          ${field(`<label for="sla-from">Von</label>`, `<input id="sla-from" type="date">`)}
          ${field(`<label for="sla-to">Bis</label>`, `<input id="sla-to" type="date">`)}
        </div>
        <div class="actions mt-3">
          <button type="submit" class="btn btn-primary">Als PDF herunterladen</button>
          <button type="button" class="btn btn-secondary" id="sla-preview-btn">Vorschau anzeigen</button>
        </div>
      </form>
      <div id="sla-preview"></div>
    </section>
  `;
  const presetSelect = document.getElementById("sla-preset");
  const customRange = document.getElementById("sla-custom-range");
  presetSelect.addEventListener("change", () => customRange.classList.toggle("hidden", presetSelect.value !== "custom"));

  function computeRange() {
    if (presetSelect.value === "custom") {
      // "YYYY-MM-DD" als Ortszeit lesen (new Date("2026-08-01") wäre UTC-Mitternacht) und den
      // Bis-Tag einschließen: `to` ist exklusiv, also Beginn des Folgetags.
      const local = (value) => {
        const [y, m, d] = String(value).split("-").map(Number);
        return new Date(y, m - 1, d);
      };
      const fromValue = document.getElementById("sla-from").value;
      const toValue = document.getElementById("sla-to").value;
      // Ohne beide Tage oder mit Ende vor Beginn gibt es keinen Zeitraum — vorab melden statt NaN an den Server zu schicken.
      if (!fromValue || !toValue) return { error: "Bitte „Von“ und „Bis“ wählen.", field: fromValue ? "sla-to" : "sla-from" };
      if (toValue < fromValue) return { error: "„Bis“ liegt vor „Von“.", field: "sla-to" };
      const toDay = local(toValue);
      return { from: local(document.getElementById("sla-from").value).getTime(), to: new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate() + 1).getTime() };
    }
    return slaPresetRange(presetSelect.value);
  }

  const slaForm = document.getElementById("sla-form");
  slaForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const customerId = document.getElementById("sla-customer").value;
    if (!customerId) { stackDialog.fieldError(slaForm, "Bitte Kunden wählen.", "sla-customer"); return; }
    stackDialog.clearFieldError(slaForm);
    const { from, to, error, field } = computeRange();
    if (error) { stackDialog.fieldError(slaForm, error, field); return; }
    window.open(`/api/sla?customerId=${customerId}&from=${from}&to=${to}&format=pdf`, "_blank");
  });
  document.getElementById("sla-preview-btn").addEventListener("click", async () => {
    const customerId = document.getElementById("sla-customer").value;
    if (!customerId) { stackDialog.fieldError(slaForm, "Bitte Kunden wählen.", "sla-customer"); return; }
    stackDialog.clearFieldError(slaForm);
    const { from, to, error, field } = computeRange();
    if (error) { stackDialog.fieldError(slaForm, error, field); return; }
    const previewEl = document.getElementById("sla-preview");
    previewEl.innerHTML = `<div class="skeleton-line"></div>`;
    try {
      const report = await api(`/api/sla?customerId=${customerId}&from=${from}&to=${to}`);
      previewEl.innerHTML = `<h3 class="mt-4">${escapeHtml(report.periodLabel)}</h3>
        ${report.monitors.length === 0 ? `<div class="empty-state"><p>Für diesen Kunden gibt es im Zeitraum keine Monitore.</p></div>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Vorschau des Leistungsnachweises</caption><thead><tr><th scope="col">Monitor</th><th scope="col" class="num">Verfügbarkeit</th><th scope="col">Vorfälle</th></tr></thead><tbody>
        ${report.monitors.map((m) => `<tr><td>${escapeHtml(m.name)}</td><td class="num">${fmtPct(m.availabilityPercent)}</td><td>${m.incidents.length}</td></tr>`).join("")}
        </tbody></table></div>`}`;
    } catch (err) {
      previewEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      announceError(err.message);
    }
  });
}

// --- Deep-Links ------------------------------------------------------------------------------
// Konvention der Operations Console (Vertrag Punkt 4): `?customer=<centralId>` als uuid. Die alte
// Fassung ließ im Hash ausschließlich reine Ziffern zu — jede uuid fiel still durch und der
// Deep-Link aus dem Cockpit tat einfach nichts.
// Jetzt gilt: sieht der Wert wie eine uuid aus, wird er über `central_id` aufgelöst; ist es eine
// reine Zahl, bleibt es die lokale ID. Der Parameter wird in BEIDEN Quellen gesucht, im Hash und
// in `location.search` — die Shell hängt ihn an Navigationslinks, also vor dem `#`.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function deepLinkParams() {
  const params = new URLSearchParams(location.search);
  const hash = location.hash || "";
  const qIndex = hash.indexOf("?");
  const hashParams = new URLSearchParams(qIndex >= 0 ? hash.slice(qIndex + 1) : "");
  // Der Hash gewinnt: er ist der explizitere, vom Cockpit gesetzte Teil des Links.
  for (const [key, value] of hashParams) params.set(key, value);
  const path = (qIndex >= 0 ? hash.slice(0, qIndex) : hash).replace(/^#\/?/, "");
  return { path, params };
}

// Auflösung uuid → lokale ID. Braucht den Kundencache; ist er noch leer oder die uuid dort
// unbekannt, gibt es keinen Filter statt eines falschen.
function resolveCustomerParam(raw) {
  if (!raw) return "";
  const value = String(raw).trim();
  if (/^\d+$/.test(value)) return value;
  if (!UUID_RE.test(value)) return "";
  const hit = customersCache.find((c) => c.centralId === value);
  return hit ? String(hit.id) : "";
}

let pendingCustomerParam = "";
let pendingMonitorId = null;

// Adresse der Form #/xyz, die keine Ansicht dieser App ist (Tippfehler, altes Lesezeichen): Hinweis und
// Rückfall auf die Übersicht (RA-01). Sprungmarken wie #main (Skip-Link) sind keine Routen.
function isUnknownRoute(path) {
  if (!/^#\//.test(location.hash || "")) return false;
  const tab = path.split("/")[0];
  return tab !== "" && !TABS.includes(tab) && tab !== "kunden" && tab !== "monitore";
}

function applyDeepLink() {
  const { path, params } = deepLinkParams();
  const tab = path.split("/")[0];
  if (isUnknownRoute(path) && window.stackShell) { window.stackShell.unknownRoute({ home: "#/overview" }); return; }
  if (TABS.includes(tab)) activeTab = tabAllowed(tab) ? tab : "overview";
  else if (tab === "kunden" || tab === "monitore") activeTab = "monitors";
  pendingCustomerParam = params.get("customer") || "";
  const monitor = params.get("monitor");
  pendingMonitorId = monitor && /^\d+$/.test(monitor) ? Number(monitor) : null;
  // Bewusst KEIN Sprung auf „Monitore", nur weil ?customer= dabei ist: die Shell hängt den aktiven
  // Kunden an jeden Navigationslink, und wer „Monitoring" anklickt, will die Übersicht mit den
  // Alarmkarten sehen (QA 2026-09-22). Der Kundenfilter wird beim ersten Öffnen von „Monitore"
  // übernommen; Cockpit-Links zeigen ohnehin direkt auf #/monitors?customer=.
}

// Nach dem Laden des Kundencaches: uuid auflösen und den Filter setzen. Wird von renderMonitors()
// aufgerufen, weil erst dort `customersCache` sicher gefüllt ist.
function consumePendingCustomerParam() {
  if (!pendingCustomerParam) return false;
  const local = resolveCustomerParam(pendingCustomerParam);
  pendingCustomerParam = "";
  if (!local) return false;
  monitorsFilter.customerId = local;
  return true;
}

// Ein Klick auf einen Monitor-Link ändert nur den Hash — ohne diesen Zuhörer passiert nichts.
// Der `monitor`-Parameter wird sofort wieder aus der Adresse genommen (replaceState, löst kein
// zweites hashchange aus), damit derselbe Link ein zweites Mal wieder greift.
function handleHashNavigation() {
  const { path, params } = deepLinkParams();
  const monitor = params.get("monitor");
  const customer = params.get("customer");
  if (isUnknownRoute(path) && window.stackShell) { window.stackShell.unknownRoute({ home: "#/overview" }); return; }
  if (customer) pendingCustomerParam = customer;
  const targetTab = TABS.includes(path) ? path : (path === "" ? "overview" : activeTab);
  if (monitor && /^\d+$/.test(monitor)) {
    history.replaceState(null, "", `#/${targetTab}${customer ? `?customer=${encodeURIComponent(customer)}` : ""}`);
  }
  if (targetTab !== activeTab) setActiveTab(targetTab, { fromHash: true });
  else if (customer && activeTab === "monitors") renderMonitors();
  if (monitor && /^\d+$/.test(monitor)) openMonitorDetail(Number(monitor));
}

// --- Boot ----------------------------------------------------------------------------------------
(async function init() {
  // Rechte zuerst: Reiter ohne Recht werden entfernt, bevor die Reiterleiste verdrahtet wird.
  try {
    me = await api("/api/me");
    if (me.isAdmin) document.getElementById("admin-link")?.classList.remove("hidden");
    if (window.stackPerms) window.stackPerms.init(me);
  } catch {}
  hideForbiddenTabs();
  applyDeepLink();
  wireTabs();
  wireAlertActions();
  // Kundenwechsel in der App-Shell setzt den Kundenfilter der Monitorliste (Vertrag 2.5).
  window.addEventListener("hashchange", handleHashNavigation);
  document.addEventListener("stack:customer", (ev) => {
    const centralId = ev.detail && ev.detail.id ? ev.detail.id : (window.stack && window.stack.customer && window.stack.customer.id) || null;
    // Wann genau das erste Ereignis eintrifft, ist ein Wettlauf (Shell-Init vs. der eigene
    // api("/api/me")-Aufruf) -- deshalb nicht "beim Start vorlesen", sondern schlicht das erste
    // beobachtete Ereignis als Wiederherstellung behandeln, nie als Wechsel.
    const isFirst = !sawFirstStackCustomerEvent;
    sawFirstStackCustomerEvent = true;
    const changed = !isFirst && centralId !== lastStackCustomerId;
    lastStackCustomerId = centralId;
    monitorsFilter.customerId = centralId ? resolveCustomerParam(centralId) : "";
    if (activeTab === "monitors") renderMonitors();
    // Nur umschalten, wenn sich die Kundenwahl wirklich geändert hat UND ein Kunde gewählt ist --
    // sonst reißt das initiale Shell-Ereignis (kein Kunde) jeden Deep-Link auf #/overview zurück.
    else if (changed && centralId) setActiveTab("monitors");
  });
  await render();
  // Ein Deep-Link auf einen einzelnen Monitor öffnet dessen Detailansicht direkt — das ist das
  // Ziel, auf das `attention`/`search`/`summary` zeigen.
  if (pendingMonitorId != null) {
    const id = pendingMonitorId;
    pendingMonitorId = null;
    openMonitorDetail(id);
  }
})();
