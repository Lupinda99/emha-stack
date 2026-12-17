// rmm-admin-ui.js — RMM › RMM-Einstellungen (Portal, Nutzerwunsch 2026-09-28; bis zum
// Navigations-Umbau Welle 2 „RMM-Verwaltung", bis zum Auftrag doku-rmm 2026-09-29 „Konfiguration" —
// „Konfiguration meint eigentlich die globalen Einstellungen"; seit Audit B (2026-11-13) überall
// „RMM-Einstellungen"; die Adresse #/rmm/konfiguration bleibt).
//
// Alles Einstellbare des RMM hängt hier: sechs Gruppen (Überblick · Regeln · Software · Automatisierung ·
// Geräte · Erweitert) als Reiterzeile unter dem Kopf, darunter die Bereiche der gewählten Gruppe. KEINE
// zweite Navigationsspalte neben der Seitenleiste der App (Audit B, D1). „Erweitert" (Funktionsschalter,
// Agent-Versionen, Signierschlüssel, Agent-Lebenszyklus) zeigt seine Bereiche erst, wenn man die Gruppe
// öffnet. Die Bereiche sind die bestehenden Seiten (Richtlinien, Checks, Softwarekatalog …); sie bekommen
// Reiter und Kopf von außen, genau wie die Dashboard-Reiter (withRmmTabs), und brauchen dafür keine
// eigene Änderung. Alte Adressen bleiben gültig (jede Seite behält ihre Adresse).
//
// Seit Welle 2 ohne Kundenwähler und ohne Kundenseiten: was nur für einen Kunden gilt, steht beim
// Kunden (Reiter RMM-Einstellungen, renderCustomerRmmSettings unten). Von dort öffnen die Links
// „Nur für diesen Kunden" die Bereiche hier mit ?kunde=<id> (Filter, s. rmmAdminApplyCustomerFilter).

// Gruppen, Einträge und Reihenfolge laut Audit B 2026-11-13 (Inventar alt → neu: docs/plans/2026-11-13-doku-rmm-einstellungen.md);
// die can()-Bedingungen je Eintrag sind unverändert aus der früheren Verwaltung übernommen. label = Name in der
// Leiste UND Überschrift der Seite, intro = der eine Einleitungssatz im Kopf (nur wenn die Seite keinen eigenen hat).
const RMM_ADMIN_GROUPS = () => [
  { key: "start", title: "Überblick", items: [
    { key: "start", label: "Überblick", href: "#/rmm/konfiguration", intro: "Einrichtung und Zustand auf einen Blick. Was nur für einen Kunden gilt, stellst du beim Kunden unter RMM-Einstellungen ein." },
  ] },
  { key: "regeln", title: "Regeln", items: [
    { key: "richtlinien", label: "Richtlinien", href: "#/rmm/richtlinien", intro: "Was der Agent auf den Geräten darf und wie Windows-Updates laufen — für alle, je Rolle, Kunde, Standort oder Gerät.", count: (s) => s.policy.customers + s.policy.locations + s.policy.devices + s.policy.roles },
    can("rmm.checks.edit") && { key: "checks", label: "Checks", href: "#/rmm/checks", intro: "Prüfungen, die Geräte überwachen und bei einer Abweichung einen Alarm auslösen.", count: (s) => s.checks.global + s.checks.customers },
    can("rmm.notifications.edit") && { key: "benachrichtigungen", label: "Benachrichtigungen", href: "#/rmm/benachrichtigungen", intro: "Wer bei welchem Alarm eine Nachricht bekommt.", count: (s) => s.notifications.global + s.notifications.customers },
    { key: "wartung", label: "Wartungsfenster", href: "#/rmm/wartung", intro: "Zeiträume, in denen Alarme der betroffenen Geräte ruhen.", count: (s) => s.maintenanceActive },
  ] },
  { key: "software", title: "Software", items: [
    can("rmm.software.read") && { key: "software", label: "Softwarekatalog", href: "#/rmm/software", intro: "Welche Programme das RMM kennt und auf den Geräten installieren oder aktualisieren darf.", count: (s) => s.software.global + s.software.customers },
    can("rmm.patch.approve") && { key: "updates", label: "Windows Update", href: "#/rmm/updates", intro: "Freigaben für Windows-Updates, Notbremse und zurückgehaltene Updates." },
  ] },
  { key: "automatisierung", title: "Automatisierung", items: [
    (can("rmm.script.run") || can("rmm.scripts.edit")) && { key: "skripte", label: "Skriptbibliothek", href: "#/rmm/skripte", intro: "Eigene Skripte und Vorlagen, die auf Geräten laufen dürfen.", count: (s) => s.scripts.global + s.scripts.customers },
    can("rmm.jobs.edit") && { key: "jobs", label: "Jobs", href: "#/rmm/jobs", intro: "Zeitgesteuerte und einmalige Massenaktionen auf mehreren Geräten.", count: (s) => s.jobs.enabled },
    // Automatik-Regeln (Paket P5): lesen mit rmm.view, ändern mit rmm.automation.edit (der Server prüft).
    { key: "automatik", label: "Automatik", href: "#/rmm/automatik", intro: "Regeln, die auf ein Ereignis reagieren und dann selbst handeln." },
  ] },
  { key: "geraete", title: "Geräte", items: [
    can("rmm.checks.edit") && { key: "gruppen", label: "Dynamische Gruppen", href: "#/rmm/gruppen", intro: "Gespeicherte Regeln, die Geräte automatisch zu einer Gruppe zusammenfassen.", count: (s) => s.groups.global + s.groups.customers },
    { key: "agenten", label: "Agent-Freigaben", href: "#/rmm/agenten", intro: "Neue Agenten warten hier auf deine Freigabe, bevor sie Befehle bekommen.", count: (s) => s.agents.pending },
  ] },
  // Selten gebraucht, in Teilen riskant: die Gruppe zeigt ihre Bereiche erst nach dem Öffnen.
  { key: "erweitert", title: "Erweitert", items: [
    can("rmm.flags.edit") && { key: "flags", label: "Funktionsschalter und Notaus", href: "#/rmm/flags", intro: "Riskante Funktionen sind aus, bis jemand sie freischaltet; der Notaus hält Befehle sofort an.", count: (s) => s.stops.length },
    can("rmm.versions.edit") && { key: "agent-versionen", label: "Agent-Versionen", href: "#/rmm/agent-versionen", intro: "Welche Agent-Version als aktuell, empfohlen und mindestens gilt, und welche Releases die Agenten selbst einspielen." },
    // Signierte Befehle (Paket H2): eigene WebAuthn-Schlüssel, für Admins die Vertrauensliste (rmm-signing-ui.js).
    can("rmm.script.run") && { key: "signierschluessel", label: "Signierschlüssel", href: "#/rmm/signierschluessel", intro: "Eigene Schlüssel zum Unterschreiben von Befehlen und die Vertrauensliste der Agenten." },
    { key: "lebenszyklus", label: "Agent-Lebenszyklus", href: "#/rmm/agenten?ansicht=lebenszyklus", intro: "Stilllegung alter Agenten, doppelt registrierte Geräte, Zugänge mit Ablauf und der Wiederanlauf nach einem Ausfall." },
  ] },
].map((g) => ({ ...g, items: g.items.filter(Boolean) })).filter((g) => g.items.length);
// Alter Name: Tests und Alt-Code lesen die Gruppen unter diesem Namen.
const RMM_ADMIN_SECTIONS = RMM_ADMIN_GROUPS;

let rmmAdminActive = null;           // Schlüssel des aktiven Eintrags, null = keine Einstellungsseite
let rmmAdminObserver = null;
let rmmAdminSummary = { at: 0, data: null };
let rmmAdminNavEl = null;            // zuletzt gebaute Reiterzeilen, wiederverwendet beim Neuzeichnen
let rmmAdminNavKey = "";

const rmmAdminItems = () => RMM_ADMIN_GROUPS().flatMap((g) => g.items);
const rmmAdminGroupOf = (key) => RMM_ADMIN_GROUPS().find((g) => g.items.some((i) => i.key === key));

// Zwei Reiterzeilen unter dem Kopf: die Gruppen, darunter die Bereiche der gewählten Gruppe (Pillen).
// Eine Gruppe mit nur einem Bereich (Überblick) hat keine zweite Zeile.
function rmmAdminNavHtml() {
  const groups = RMM_ADMIN_GROUPS();
  const current = rmmAdminGroupOf(rmmAdminActive) || groups[0];
  const tab = (g) => `<a class="tab-btn${g.key === current.key ? " active" : ""}" href="${g.items[0].href}" data-admin-group="${g.key}"${g.key === current.key ? ' aria-current="page"' : ""}>${escapeHtml(g.title)} <span class="tab-count" data-group-count="${g.key}" hidden></span></a>`;
  const pill = (i) => `<a class="tab-btn${i.key === rmmAdminActive ? " active" : ""}" href="${i.href}" data-nav="${i.key}"${i.key === rmmAdminActive ? ' aria-current="page"' : ""}>${escapeHtml(i.label)} <span class="tab-count"></span></a>`;
  return `<div class="rmm-admin-nav">
    <nav class="tabs" aria-label="RMM-Einstellungen">${groups.map(tab).join("")}</nav>
    ${current.items.length > 1 ? `<nav class="tabs is-pills mb-4" aria-label="Bereiche: ${escapeHtml(current.title)}">${current.items.map(pill).join("")}</nav>` : ""}
  </div>`;
}

// Zähler in den Reitern nachtragen, sobald der Stand da ist (höchstens einmal je Minute geladen).
async function rmmAdminLoadSummary() {
  if (Date.now() - rmmAdminSummary.at >= 60000 || !rmmAdminSummary.data) {
    rmmAdminSummary = { at: Date.now(), data: await api("/api/rmm/admin/summary") };
  }
  return rmmAdminSummary.data;
}
async function rmmAdminFillCounts(nav) {
  let s;
  try { s = await rmmAdminLoadSummary(); } catch { return; }
  for (const i of rmmAdminItems()) {
    if (!i.count) continue;
    const el = nav.querySelector(`[data-nav="${i.key}"] .tab-count`);
    const v = i.count(s);
    if (el) el.textContent = v ? String(v) : "";
  }
  // Ein Notaus in „Erweitert" darf nicht unter dem geschlossenen Reiter verschwinden (Zeichen + Wort, nicht nur Farbe).
  const stops = nav.querySelector('[data-group-count="erweitert"]');
  if (stops && s.stops && s.stops.length) {
    stops.textContent = `✕ ${s.stops.length}`;
    stops.title = "Notaus oder Notbremse aktiv";
    stops.hidden = false;
  }
  if (nav.isConnected) rmmAdminRevealActive(nav);
}

// Alte Pfade im Kopf vereinheitlichen: „RMM", „RMM / Konfiguration", „Globale RMM-Einstellungen" → „RMM / RMM-Einstellungen".
// Tiefere Pfade (Skript, Job, Regel) behalten ihr Ende.
function rmmAdminCrumbFix(crumb) {
  if (!crumb || crumb.dataset.rmmAdmin) return;
  const links = [...crumb.querySelectorAll("a")];
  if (!links.length) return;
  const text = (a) => a.textContent.trim();
  const settings = `<a href="#/rmm/konfiguration">RMM-Einstellungen</a>`;
  if (text(links[0]) === "Globale RMM-Einstellungen") {
    links[0].outerHTML = `<a href="#/rmm">RMM</a> / ${settings}`;
  } else if (text(links[0]) === "RMM" && links[1] && /Konfiguration|RMM-Einstellungen/.test(text(links[1]))) {
    links[1].textContent = "RMM-Einstellungen";
  } else if (text(links[0]) === "RMM" && !links.some((a) => a.getAttribute("href") === "#/rmm/konfiguration")) {
    links[0].insertAdjacentHTML("afterend", ` / ${settings}`);
  } else return;
  crumb.dataset.rmmAdmin = "1";
}

// Kopf jeder Einstellungsseite: Pfad „RMM / RMM-Einstellungen", H1 = Name in der Reiterzeile (nur auf der Seite selbst,
// nicht auf Unterseiten wie einem Skript), und genau ein Einleitungssatz, wenn die Seite keinen eigenen mitbringt.
function rmmAdminFixHeader() {
  const head = view.querySelector(":scope > .view-header");
  const item = rmmAdminItems().find((i) => i.key === rmmAdminActive);
  if (!head || !item) return;
  rmmAdminCrumbFix(head.querySelector(".crumb"));
  const h1 = head.querySelector("h1");
  if (!h1) return;
  const onPage = window.location.hash.split("?")[0] === item.href.split("?")[0];
  if (onPage && h1.textContent.trim() !== item.label && !h1.querySelector("*")) h1.textContent = item.label;
  // Tab-Titel mit Bereich: „Überblick · RMM-Einstellungen · Dokumentation" statt nur „Überblick" (AX-07).
  const viewTitle = `${h1.textContent.trim()} · RMM-Einstellungen`;
  if (h1.textContent.trim() !== "RMM-Einstellungen" && h1.getAttribute("data-view-title") !== viewTitle) {
    h1.setAttribute("data-view-title", viewTitle);
    if (window.stackShell && typeof window.stackShell.updateViewTitle === "function") window.stackShell.updateViewTitle();
  }
  if (onPage && !head.querySelector("h1 ~ p, h1 + p") && !head.querySelector("[data-admin-intro]")) {
    h1.insertAdjacentHTML("afterend", `<p class="measure muted" data-admin-intro>${escapeHtml(item.intro)}</p>`);
  }
}

// Reiterzeilen stehen direkt unter dem Kopf (Playbook: Reiter direkt unter dem .view-header, nie in einer Karte).
// Läuft nach jedem Neuzeichnen der Seite erneut.
function ensureRmmAdmin() {
  if (!rmmAdminActive || !window.location.hash.startsWith("#/rmm")) return;
  // Ohne RMM-Recht gibt es keine Navigation (die Route zeigt die Sperrseite, Abnahme H6).
  if (!can("rmm.view")) return;
  rmmAdminFixHeader();
  if (view.querySelector(":scope > .rmm-admin-nav")) return;
  // Zeichnet eine Seite sich neu (Filter, Aktualisieren), bleibt die Zeile dieselbe — samt
  // Auswahl und Zählern, ohne erneutes Laden.
  const key = String(rmmAdminActive);
  let nav;
  if (rmmAdminNavEl && rmmAdminNavKey === key) {
    nav = rmmAdminNavEl;
  } else {
    const holder = document.createElement("div");
    holder.innerHTML = rmmAdminNavHtml();
    nav = holder.firstElementChild;
    rmmAdminNavEl = nav;
    rmmAdminNavKey = key;
    rmmAdminFillCounts(nav);
  }
  const head = view.querySelector(":scope > .view-header");
  // Eigene Unterreiter einer Seite (Software: Katalog · Bestand · Schwachstellen) stehen unter der Reiterzeile.
  const sub = view.querySelector(":scope > .rmm-subtabs");
  if (sub) sub.before(nav); else if (head) head.after(nav); else view.prepend(nav);
  rmmAdminRevealActive(nav);
}

// Schmale Schirme (390 px): die Reiterzeile wischt man waagerecht (tokens.css), der aktive Reiter
// („Erweitert" ganz rechts) läge sonst außerhalb. Beim Einhängen läuft die Zeile neu an, ein wieder
// eingehängtes Element verliert seine Scrollposition — deshalb hier nach jedem Einhängen und nach
// dem Nachtragen der Zähler, die die Zeile verbreitern. Ohne Überlauf ändert sich nichts.
function rmmAdminRevealActive(nav) {
  requestAnimationFrame(() => {
    for (const row of nav.querySelectorAll(".tabs")) {
      const active = row.querySelector('[aria-current="page"]');
      if (!active || row.scrollWidth <= row.clientWidth) continue;
      const a = active.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      if (a.width && (a.left < r.left || a.right > r.right)) row.scrollLeft += a.left - r.left - (r.width - a.width) / 2;
    }
  });
}

// --- Kundenfilter ?kunde=<id> (Navigations-Umbau Welle 2) ----------------------------------------
//
// Kunde › RMM-Einstellungen › „Nur für diesen Kunden" öffnet die Einstellungsseiten mit
// ?kunde=<id>. Die Seiten selbst bleiben unverändert (Global Constraint 5); sie markieren nur ihre
// Zeilen mit data-customer-id (leer = global). Hier werden Zeilen anderer Kunden UND globale
// ausgeblendet, darüber steht „gefiltert auf <Kunde> · Filter entfernen". Ein eigener Beobachter
// (subtree), weil manche Seiten nur Teile neu zeichnen (Reiter, Nachladen).
let rmmAdminKunde = null;            // {id, name} aus ?kunde=, null = kein Filter
let rmmAdminKundeObserver = null;

function rmmAdminApplyCustomerFilter() {
  if (!rmmAdminKunde || !rmmAdminActive) return;
  const nav = view.querySelector(":scope > .rmm-admin-nav");
  if (!nav) return;
  const want = String(rmmAdminKunde.id);
  const rows = [...view.querySelectorAll("[data-customer-id]")];
  let shown = 0;
  for (const r of rows) {
    const keep = r.getAttribute("data-customer-id") === want;
    if (keep) shown += 1;
    if (r.hidden === keep) r.hidden = !keep;
  }
  // Review Welle 2 M4: Karten/Abschnitte, deren Zeilen alle ausgeblendet sind, ebenfalls ausblenden
  // (z. B. Skript-Kategorien ohne kundeneigenes Skript).
  for (const sec of view.querySelectorAll("section")) {
    const own = [...sec.querySelectorAll("[data-customer-id]")];
    if (!own.length) continue;
    const empty = own.every((r) => r.hidden);
    if (sec.hidden !== empty) sec.hidden = empty;
  }
  let hint = view.querySelector(":scope > [data-kunde-filter]");
  const text = rows.length && shown === 0
    ? "keine kundeneigenen Einträge"
    : `${rows.length ? `${shown} von ${rows.length} Einträgen · ` : ""}nur Einträge dieses Kunden`;
  if (!hint) {
    const path = window.location.hash.split("?")[0];
    nav.insertAdjacentHTML("afterend", `<div class="callout mb-4" role="status" data-kunde-filter><p><span aria-hidden="true">i</span>
      Gefiltert auf <strong>${escapeHtml(rmmAdminKunde.name)}</strong> (<span data-kunde-filter-count>${escapeHtml(text)}</span>) ·
      <a href="${escapeHtml(path)}">Filter entfernen</a> · <a href="#/kunden/${encodeURIComponent(want)}/rmm?abschnitt=kunde">Zurück zu den RMM-Einstellungen des Kunden</a></p></div>`);
  } else {
    const c = hint.querySelector("[data-kunde-filter-count]");
    if (c && c.textContent !== text) c.textContent = text;
  }
}

function rmmAdminSetCustomerFilter(query) {
  const raw = query && query.get ? query.get("kunde") : null;
  const id = Number(raw);
  if (!raw || !Number.isInteger(id) || id <= 0) { rmmAdminKunde = null; return; }
  rmmAdminKunde = { id, name: `Kunde ${id}` };
  api(`/api/customers/${id}`).then(({ customer }) => {
    if (!rmmAdminKunde || rmmAdminKunde.id !== id || !customer) return;
    rmmAdminKunde = { id, name: customer.name };
    const strong = view.querySelector("[data-kunde-filter] strong");
    if (strong) strong.textContent = customer.name;
  }).catch(() => {});
  if (!rmmAdminKundeObserver) {
    rmmAdminKundeObserver = new MutationObserver(rmmAdminApplyCustomerFilter);
    rmmAdminKundeObserver.observe(view, { childList: true, subtree: true });
  }
}

function withRmmAdmin(key, rendering, query) {
  const out = withRmmTabs("konfiguration", rendering);
  rmmAdminActive = key;
  // Pfad im Kopf je Bereich — nicht jede Seite setzt ihn selbst, sonst blieb der der vorigen
  // stehen („Agent-Lebenszyklus" über der Skriptbibliothek). Tiefere Pfade (Skript, Job) setzen
  // die Seiten nach dem Laden weiterhin selbst.
  const section = rmmAdminItems().find((i) => i && i.key === key);
  if (section && key !== "start") setHeaderPath(["RMM", "#/rmm"], ["RMM-Einstellungen", "#/rmm/konfiguration"], section.label);
  rmmAdminSetCustomerFilter(query);
  if (!rmmAdminObserver) {
    rmmAdminObserver = new MutationObserver(ensureRmmAdmin);
    rmmAdminObserver.observe(view, { childList: true });
  }
  ensureRmmAdmin();
  return out.then((result) => { ensureRmmAdmin(); rmmAdminApplyCustomerFilter(); return result; });
}

// --- Zustand (#/rmm/konfiguration) ----------------------------------------------------------------

function rmmAdminStopsText(stops) {
  const names = { agent_commands: "Notaus (alle Befehle)", automation_commands: "Notaus (Skripte und Automatik)", patch_rollout: "Patch-Notbremse" };
  return stops.map((s) => {
    const where = s.scope === "global" ? " für alle"
      : [s.customerName, s.where].filter(Boolean).length ? ` bei ${[s.customerName, s.where].filter(Boolean).join(", ")}` : "";
    return `${names[s.flag] || s.flag}${where}`;
  }).join(" · ");
}

// Wohin die Notaus-Kachel führt — nur auf Seiten, die man auch öffnen darf.
function rmmAdminStopHref(stops) {
  const onlyBrake = stops.length && stops.every((x) => x.flag === "patch_rollout");
  if (onlyBrake && can("rmm.patch.approve")) return "#/rmm/updates";
  if (can("rmm.flags.edit")) return "#/rmm/flags";
  return can("rmm.patch.approve") ? "#/rmm/updates" : "#/rmm/konfiguration";
}

function rmmAdminLevelText(level) {
  return { restricted: "Eingeschränkt", standard: "Standard", full: "Voll", custom: "Individuell" }[level] || level;
}

// Einstieg für Nicht-Experten (Auftrag doku-rmm 2026-09-29): die Einrichtung in vier Schritten,
// jeder mit Link und Zustand (Zeichen + Wort). Einklappbar, sobald alles steht.
function rmmAdminGuideHtml(s) {
  const done = (ok, yes, no) => (ok ? rmmStatusBadge("ok", yes) : rmmStatusBadge("warn", no));
  const steps = [
    { title: "Globale Einstellungen prüfen", text: "Was der Agent auf allen Geräten darf (Fernwartung) und wie Windows-Updates laufen. Die Werkseinstellung passt für die meisten; Abweichungen für Server oder einzelne Kunden legst du als Richtlinie an.", href: "#/rmm/richtlinien", link: "Richtlinien öffnen", state: done(s.policy.roles + s.policy.customers + s.policy.locations + s.policy.devices > 0, "Richtlinien angelegt", "nur Globale Einstellungen") },
    can("rmm.checks.edit") && { title: "Checks per Vorlage anlegen", text: "Checks prüfen die Geräte (Plattenplatz, Dienste, Virenschutz …) und melden Alarme. Am schnellsten über „Vorlage anwenden“: Grundschutz für Server und Arbeitsplätze.", href: "#/rmm/checks", link: "Checks öffnen", state: done(s.checks.global + s.checks.customers > 0, `${s.checks.global + s.checks.customers} aktiv`, "noch keine") },
    can("rmm.notifications.edit") && { title: "Benachrichtigungen einrichten", text: "Wer bei einem Alarm eine Nachricht bekommt. Ohne Regel sieht man Alarme nur hier in der Liste.", href: "#/rmm/benachrichtigungen", link: "Benachrichtigungen öffnen", state: done(s.notifications.global + s.notifications.customers > 0, "eingerichtet", "keine Regel") },
    { title: "Agent beim Kunden installieren", text: "Beim Kunden im Reiter RMM-Einstellungen → Agent installieren: Installationsdatei je Standort herunterladen und auf den Geräten ausführen.", href: "#/kunden", link: "Kunden öffnen", state: done(s.agents.active > 0, `${s.agents.active} Agenten aktiv`, "noch kein Agent") },
  ].filter(Boolean);
  const allDone = s.agents.active > 0 && s.checks.global + s.checks.customers > 0;
  return `<section class="card" data-fold="rmm-einrichtung"${allDone ? ' data-fold-default="closed"' : ""}>
    <h2 class="mt-0">So richtest du das RMM ein</h2>
    <ol class="stack stack-sm mt-0 mb-0">${steps.map((st) => `<li><div class="cluster"><strong>${escapeHtml(st.title)}</strong>${st.state}</div>
      <p class="m-0 text-sm muted measure">${escapeHtml(st.text)} <a href="${st.href}">${escapeHtml(st.link)}</a></p></li>`).join("")}</ol>
  </section>`;
}

async function renderRmmAdmin() {
  view.innerHTML = loadingHtml("Lädt RMM-Einstellungen …");
  setHeaderPath(["RMM", "#/rmm"], "RMM-Einstellungen");
  rmmAdminSummary.at = 0;
  const s = await rmmAdminLoadSummary();
  const p = s.policy;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>RMM-Einstellungen</h1>
        <p class="measure muted">Einrichtung und Zustand auf einen Blick. Die Bereiche wählst du in den Reitern darunter; was nur für einen Kunden gilt, stellst du beim Kunden unter RMM-Einstellungen ein.</p></div>
    </div>
    ${rmmAdminGuideHtml(s)}
    <section class="card mt-4">
      <h2 class="mt-0">Zustand</h2>
      <div class="kpi-grid">
        ${kpiTileHtml({ label: "Fernwartung (global)", value: rmmAdminLevelText(p.level), sub: p.customers ? `${plural(p.customers, "Kunde hat", "Kunden haben")} eine eigene Richtlinie` : "kein Kunde weicht ab", href: "#/rmm/richtlinien" })}
        ${kpiTileHtml({ label: s.stops.length ? "Angehalten" : "Befehle und Updates", value: s.stops.length ? String(s.stops.length) : "laufen", sub: s.stops.length ? rmmAdminStopsText(s.stops) : "kein Notaus, keine Notbremse", tone: s.stops.length ? "st-crit" : "st-ok", href: rmmAdminStopHref(s.stops) })}
        ${kpiTileHtml({ label: "Warten auf Freigabe", value: String(s.agents.pending), sub: `${s.agents.active} Agenten aktiv${s.agents.quarantined ? `, ${s.agents.quarantined} in Quarantäne` : ""}`, tone: s.agents.pending ? "st-warn" : "", href: "#/rmm/agenten" })}
        ${kpiTileHtml({ label: "Wartungsfenster aktiv", value: String(s.maintenanceActive), sub: s.maintenanceActive ? `Alarme ruhen dort${s.maintenanceSeries ? ` · ${plural(s.maintenanceSeries, "Serie", "Serien")}` : ""}` : s.maintenanceSeries ? plural(s.maintenanceSeries, "Serie geplant", "Serien geplant") : "keins", href: "#/rmm/wartung" })}
      </div>
    </section>`;
  if (window.stackFold) window.stackFold.wire(view, { storageKey: "doku.folds" });
}

// --- Kunde › RMM-Einstellungen (#/kunden/:id/rmm) -------------------------------------------------
//
// Navigations-Umbau Welle 2 (2026-09-28): bis dahin #/rmm/verwaltung/kunde/:id (Seite in der
// RMM-Seitenleiste) plus #/rmm/verwaltung/kunde/:id/agenten (Agenten und Installation). Beides lebt
// jetzt als EIN Reiter beim Kunden. Den Kopf (Name, Reiter) liefert withCustomerTabs
// (customer-tabs-ui.js); der Knopf „Richtlinie bearbeiten …" steht im eigenen .view-header und
// wird von dort in den Kundenkopf gerettet ([data-edit-customer]).
//
// Abschnitte, per ?abschnitt=<key> direkt anspringbar (Kacheln, „Agent installieren" in der
// Geräteliste, alte Adresse #/kunden/:id?agent=1):
//   grundschutz · richtlinie · installation · updates · software-updates · datensicherung · virenschutz · notaus · bedenkzeit · kunde
// Die Agenten selbst (Aktionen, Freigabe, Neuanmeldungen, eingegangenes Inventar) liegen seit der
// Abschluss-Fixrunde beim Gerät bzw. als Hinweisleiste über Kunde › Geräte — hier nur die Kennzahl.
const RMM_SETTINGS_SECTIONS = {
  // Grundschutz (Paket G2): Kachel im Kundenstamm, Attention „verbotene Software“ (deep-link /grundschutz).
  grundschutz: "rmm-sec-grundschutz",
  richtlinie: "rmm-sec-richtlinie",
  installation: "agent",
  updates: "rmm-sec-updates",
  "software-updates": "rmm-sec-swupdates",
  datensicherung: "rmm-sec-backup",
  virenschutz: "rmm-sec-av",
  notaus: "rmm-sec-notaus",
  bedenkzeit: "rmm-bedenkzeit",
  kunde: "rmm-sec-kunde",
};

// Nach dem Einsetzen des Kundenkopfs aufrufen (sonst verschiebt der Kopf die Seite danach noch).
function rmmSettingsScrollTo(key) {
  const id = RMM_SETTINGS_SECTIONS[key];
  if (!id) return;
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ block: "start" });
}

const RMM_KILL_SWITCH_LABELS = {
  agent_commands: { label: "Notaus: alle Befehle", help: "Die Agenten dieses Kunden holen keine Befehle mehr ab (außer Prozesse anzeigen/beenden). Sie melden weiter." },
  automation_commands: { label: "Notaus: Skripte und Automatik", help: "Skripte, Jobs, Checks mit Behebung und Patchverwaltung legen bei diesem Kunden keine Befehle an. Werkzeuge am Gerät gehen weiter." },
  patch_rollout: { label: "Patch-Notbremse", help: "Bei diesem Kunden werden keine Windows-Updates und keine Software-Updates (WinGet) installiert (auch nicht von Hand). Suchen laufen weiter." },
};

// Zustand eines Notaus-Schalters für diesen Kunden: eigene Zeile + was darüber/daneben gilt
// (global, Standort, Gerät — die Summary liefert jedes AUS, das den Kunden trifft).
function rmmCustomerStopState(flag, own, stops) {
  const other = stops.filter((x) => x.flag === flag && x.scope !== "customer");
  const ownOff = own && own.enabled === false;
  const text = ownOff
    ? `<span class="st-text st-crit"><span aria-hidden="true">✕</span> beim Kunden ausgelöst</span>`
    : `<span class="st-text st-ok"><span aria-hidden="true">✓</span> beim Kunden nicht ausgelöst</span>`;
  const extra = other.length
    ? `<div class="text-xs muted">Außerdem aus: ${escapeHtml(other.map((x) => (x.scope === "global" ? "für alle Kunden" : x.where || x.scope)).join(", "))}</div>`
    : "";
  return { ownOff, html: text + extra };
}

// D5: Notaus je Standort/Gerät des Kunden — aktive Stopps mit „Lösen", darunter Auslösen.
function rmmPartStopsHtml(stops, { mayFlags, mayRelease, locations, devices }) {
  const mayPatch = can("rmm.patch.approve");
  const pullable = Object.keys(RMM_KILL_SWITCH_LABELS).filter((k) => mayFlags || (k === "patch_rollout" && mayPatch));
  const scopeWord = { location: "Standort", device: "Gerät" };
  const list = stops.length ? `<ul class="rel-list mt-3">${stops.map((f) => {
    const def = RMM_KILL_SWITCH_LABELS[f.flag];
    const label = `${def.label} · ${scopeWord[f.scope]} ${f.scope_name || f.scope_id}`;
    return `<li class="gap-3 flex-wrap rel-item">
      <span class="st-text st-crit"><span aria-hidden="true">✕</span> ausgelöst</span>
      <span>${escapeHtml(label)}</span>
      <span class="ml-auto">${!pullable.includes(f.flag) ? "" : mayRelease ? `<button type="button" class="btn btn-secondary btn-sm" data-part-release="${f.id}" data-label="${escapeHtml(label)}">Lösen …</button>` : `<span class="text-xs muted">Lösen darf nur, wer „Notaus lösen“ hat.</span>`}</span></li>`;
  }).join("")}</ul>` : "";
  const targets = [
    ...locations.map((l) => ({ v: `location:${l.id}`, t: `Standort ${l.name}` })),
    ...devices.map((d) => ({ v: `device:${d.id}`, t: `Gerät ${d.name}` })),
  ];
  const form = pullable.length && targets.length ? `<form class="mt-3 cluster flex-wrap gap-2" id="part-stop-form">
      <label class="sr-only" for="part-stop-target">Standort oder Gerät</label>
      <select id="part-stop-target">${targets.map((x) => `<option value="${x.v}">${escapeHtml(x.t)}</option>`).join("")}</select>
      <label class="sr-only" for="part-stop-flag">Schalter</label>
      <select id="part-stop-flag">${pullable.map((k) => `<option value="${k}">${escapeHtml(RMM_KILL_SWITCH_LABELS[k].label)}</option>`).join("")}</select>
      <button type="submit" class="btn btn-danger btn-sm">Für Standort/Gerät auslösen …</button>
    </form>` : "";
  return list || form ? `<h3 class="mt-4">Einzelne Standorte und Geräte</h3>${list}${form}` : "";
}

async function renderCustomerRmmSettings(customerId) {
  view.innerHTML = loadingHtml("Lädt RMM-Einstellungen …");
  const cidParam = encodeURIComponent(customerId);
  const [data, cust, s, agentInfo, tokenRes, flagState, gdList] = await Promise.all([
    api(`/api/rmm/policies?customerId=${cidParam}`),
    api(`/api/customers/${cidParam}`),
    api(`/api/rmm/admin/summary?customerId=${cidParam}`),
    // Installation (bisher #/kunden/:id?agent=1): darf scheitern, ohne die Seite mitzunehmen — die
    // Karte zeigt dann ihren Leerzustand.
    api(`/api/agent/info`).catch(() => null),
    api(`/api/customers/${cidParam}/enrollment-profiles`).catch(() => ({ items: [] })),
    // D5: Notaus je Standort/Gerät dieses Kunden (vorher nur auf der Seite Funktionsschalter).
    api("/api/rmm/flags").catch(() => null),
    api(`/api/customers/${cidParam}/general-devices-list`).catch(() => ({ items: [] })),
  ]);
  const customer = cust.customer;
  const cid = customer.id;
  setHeaderPath([customer.name, `#/kunden/${cid}`], "RMM-Einstellungen");
  const locations = cust.locations || [];
  const mayEdit = can("rmm.policies.edit");
  const { settings, roles } = data;

  const defaults = {};
  for (const [k, def] of Object.entries(settings)) defaults[k] = def.default;
  const globalRow = data.items.find((p) => p.scope === "global");
  const custRow = data.items.find((p) => p.scope === "customer" && p.customer_id === cid);
  const roleRows = data.items.filter((p) => p.scope === "role");
  const locRows = data.items.filter((p) => p.scope === "location");
  const devRows = data.items.filter((p) => p.scope === "device");
  const withGlobal = { ...defaults, ...policyExpand(settings, globalRow && globalRow.settings) };
  const custOwn = custRow ? custRow.settings || {} : {};
  const custExpanded = policyExpand(settings, custOwn);
  const forCustomer = { ...withGlobal, ...custExpanded };
  forCustomer.remoteLevel = s.policy.level;
  const has = (obj, k) => Object.prototype.hasOwnProperty.call(obj || {}, k);

  // Herkunft auf Kundenebene („Woher", Auftrag doku-rmm 2026-09-29): eigener Wert, sonst „geerbt
  // von: Globale Einstellungen" bzw. Werkseinstellung — mit Link. Richtlinien für Geräterollen liegen
  // darüber (Global → Rolle → Kunde): sie gelten nur, wo der Kunde nichts Eigenes setzt — dann steht
  // die Abweichung je Rolle dabei.
  const globalLayer = globalRow ? policyLayerOf(globalRow, roles) : null;
  const custLayer = custRow ? policyLayerOf(custRow, roles) : null;
  const originHtml = (k) => {
    // Die Stufe setzt eine Ebene, wenn sie remoteLevel ODER einen der Einzelschalter trägt.
    const sets = (layer) => k === "remoteLevel"
      ? has(layer, "remoteLevel") || Object.keys(layer || {}).some((x) => settings[x]?.level)
      : has(policyExpand(settings, layer), k);
    const valueIn = (layer) => k === "remoteLevel"
      ? (has(layer, "remoteLevel") ? rmmAdminLevelText(layer.remoteLevel) : "Individuell")
      : policyValueText(settings[k], policyExpand(settings, layer)[k]);
    if (sets(custOwn)) return rmmStatusBadge("info", "für diesen Kunden eingestellt");
    const base = policyOriginHtml(globalRow && sets(globalRow.settings) ? globalLayer : null);
    const byRole = roleRows.filter((r) => sets(r.settings))
      .map((r) => `<a href="#/rmm/richtlinien">${escapeHtml(roles[r.role] || r.role)}</a>: ${escapeHtml(valueIn(r.settings))}`);
    return `${base}${byRole.length ? `<div class="text-xs muted">anders für Geräterolle ${byRole.join(" · ")}</div>` : ""}`;
  };
  const summary = (obj) => policySummaryHtml(settings, obj, "keine eigene Richtlinie — alles geerbt");
  const visible = (k) => policyShown(settings[k], (key) => forCustomer[key]);
  const policyRowsHtml = (keys) => keys.filter(visible).map((k) => {
    const help = k === "remoteLevel" ? (settings[k].valueHelp || {})[forCustomer[k]] : settings[k].help;
    return `<tr>
      <th scope="row" data-label="Einstellung" data-card="title">${escapeHtml(settings[k].label)}${help ? `<div class="text-xs fw-normal muted">${escapeHtml(help)}</div>` : ""}</th>
      <td data-label="Wert"><strong>${escapeHtml(policyValueText(settings[k], forCustomer[k]))}</strong></td>
      <td data-label="Woher">${cardCellHtml(originHtml(k))}</td></tr>`;
  }).join("");
  const policyTable = (groups) => groups.map((g) => `
    <h3 class="mt-4">${escapeHtml(g.name)}</h3>
    <table class="data-table is-compact is-cards">
      <caption class="sr-only">${escapeHtml(g.name)}</caption>
      <thead><tr><th scope="col">Einstellung</th><th scope="col">Wert</th><th scope="col">Woher</th></tr></thead>
      <tbody>${policyRowsHtml(g.keys)}</tbody>
    </table>`).join("");
  const ownCount = Object.keys(custOwn).length;
  const brake = s.stops.find((x) => x.flag === "patch_rollout");
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const ownText = (o, one, many) => (o.own === 1 ? `1 ${one}` : o.own ? `${o.own} ${many}` : `keine eigenen ${many}`);
  const base = `#/kunden/${cid}/rmm`;
  const mayFlags = can("rmm.flags.edit");
  const partStops = ((flagState && flagState.items) || []).filter((f) => (f.scope === "location" || f.scope === "device")
    && Number(f.owner_customer_id) === cid && f.enabled === false && RMM_KILL_SWITCH_LABELS[f.flag]);
  const mayRelease = can("rmm.notaus.loesen");

  // „Nur für diesen Kunden": bearbeitet wird in der Konfiguration, die Seite öffnet dort mit
  // Kundenfilter (?kunde=). Rechte je Eintrag wie bisher (vorher Links ohne Filter).
  const onlyRows = [
    can("rmm.checks.edit") && { label: "Checks", href: `#/rmm/checks?kunde=${cid}`, text: `${ownText(s.checks, "Check", "Checks")} (dazu ${s.checks.global} für alle Kunden)` },
    can("rmm.notifications.edit") && { label: "Benachrichtigungen", href: `#/rmm/benachrichtigungen?kunde=${cid}`, text: `${ownText(s.notifications, "Regel", "Regeln")} (dazu ${s.notifications.global} für alle Kunden)` },
    can("rmm.software.read") && { label: "Softwarekatalog", href: `#/rmm/software?kunde=${cid}`, text: ownText(s.software, "Paket", "Pakete") },
    (can("rmm.script.run") || can("rmm.scripts.edit")) && { label: "Skripte", href: `#/rmm/skripte?kunde=${cid}`, text: ownText(s.scripts, "Skript", "Skripte") },
    can("rmm.checks.edit") && { label: "Dynamische Gruppen", href: `#/rmm/gruppen?kunde=${cid}`, text: ownText(s.groups, "Gruppe", "Gruppen") },
  ].filter(Boolean);

  view.innerHTML = `
    <div class="view-header">
      <div><h1>RMM-Einstellungen</h1>
        <p class="measure muted">Was für die Geräte dieses Kunden gilt. Was hier nicht eigens eingestellt ist, kommt aus den <a href="#/rmm/konfiguration">RMM-Einstellungen</a>.</p></div>
      <div class="view-header-actions">
        ${mayEdit ? `<button type="button" class="btn btn-primary" data-edit-customer>${custRow ? "Richtlinie bearbeiten …" : "Richtlinie anlegen …"}</button>` : ""}
      </div>
    </div>
    <section class="card">
      <h2 class="mt-0">Zustand</h2>
      <div class="kpi-grid">
        ${kpiTileHtml({ label: "Fernwartung", value: rmmAdminLevelText(s.policy.level), sub: ownCount ? `${ownCount} eigene ${ownCount === 1 ? "Einstellung" : "Einstellungen"}` : "wie die Vorgabe", href: `${base}?abschnitt=richtlinie` })}
        ${kpiTileHtml({ label: "Agenten", value: String(s.agents.active), sub: s.agents.pending ? `${s.agents.pending} warten auf Freigabe` : "keiner wartet", tone: s.agents.pending ? "st-warn" : "", href: `#/kunden/${cid}/geraete?filter=agent` })}
        ${kpiTileHtml({ label: "Installationspakete", value: String(s.profiles.active), sub: s.profiles.active ? "gültig" : "keins gültig — für neue Geräte eins anlegen", tone: s.profiles.active ? "" : "st-warn", href: `${base}?abschnitt=installation` })}
        ${kpiTileHtml({ label: s.stops.length ? "Angehalten" : "Befehle und Updates", value: s.stops.length ? String(s.stops.length) : "laufen", sub: s.stops.length ? rmmAdminStopsText(s.stops) : "kein Notaus, keine Notbremse", tone: s.stops.length ? "st-crit" : "st-ok", href: `${base}?abschnitt=notaus` })}
      </div>
    </section>
    <section class="dash-card mt-4" id="rmm-sec-grundschutz"></section>
    <section class="card mt-4" id="rmm-sec-richtlinie">
      <h2 class="mt-0">Richtlinie des Kunden</h2>
      <p class="mt-0 measure">${ownCount ? `Dieser Kunde hat eine eigene Richtlinie: ${ownCount} ${ownCount === 1 ? "Einstellung weicht" : "Einstellungen weichen"} von den Globalen Einstellungen ab.` : "Dieser Kunde hat keine eigene Richtlinie — alle Werte sind geerbt."}
        Die Spalte „Woher“ zeigt, wo ein Wert eingestellt ist; ein Klick führt dorthin.</p>
      ${policyInheritFoldHtml()}
      ${policyTable(policyGroups(settings))}
      <details class="fold mt-4"><summary>Erweitert: Intervalle, Rollout-Ringe, Agent-Updates</summary>
        <div class="fold-body">${policyTable(policyGroups(settings, { advanced: true }))}</div></details>
    </section>
    <section class="card mt-4">
      <h2 class="mt-0">Standorte</h2>
      ${locations.length ? `<table class="data-table is-cards">
        <caption class="sr-only">Richtlinien der Standorte</caption>
        <thead><tr><th scope="col">Standort</th><th scope="col">Weicht ab</th>${mayEdit ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${locations.map((l) => {
          const r = locRows.find((p) => p.location_id === l.id);
          return `<tr><th scope="row" data-label="Standort">${escapeHtml(l.name)}</th>
            <td data-label="Weicht ab" class="text-sm">${cardCellHtml(summary(r && r.settings))}</td>
            ${mayEdit ? `<td data-label="Aktionen"><button type="button" class="btn btn-ghost btn-sm" data-edit-location="${l.id}">${r ? "Richtlinie bearbeiten …" : "Richtlinie anlegen …"}</button></td>` : ""}</tr>`;
        }).join("")}</tbody></table>` : `<div class="empty-state"><p>Für diesen Kunden sind keine Standorte angelegt.</p></div>`}
    </section>
    <section class="card mt-4">
      <h2 class="mt-0">Geräte mit eigener Richtlinie</h2>
      ${devRows.length ? `<table class="data-table is-cards">
        <caption class="sr-only">Geräte mit eigener Richtlinie</caption>
        <thead><tr><th scope="col">Gerät</th><th scope="col">Weicht ab</th></tr></thead>
        <tbody>${devRows.map((p) => `<tr>
          <th scope="row" data-label="Gerät"><a class="row-link" href="#/kunden/${cid}/geraete/${p.general_device_id}/einstellungen/richtlinie">${escapeHtml(p.device_name || `Gerät #${p.general_device_id}`)}</a></th>
          <td data-label="Weicht ab" class="text-sm">${cardCellHtml(summary(p.settings))}</td></tr>`).join("")}</tbody></table>`
        : `<div class="empty-state"><p>Kein Gerät hat eine eigene Richtlinie. Das legst du auf der Geräteseite unter Einstellungen › Richtlinie fest oder über RMM › RMM-Einstellungen › Richtlinien › Richtlinie anlegen.</p></div>`}
    </section>
    <div class="mt-4">${agentCardHtml(cid, agentInfo, tokenRes.items, locations)}</div>
    <div class="dash-grid mt-4">
      <section class="dash-card" id="rmm-sec-updates">
        <header class="dash-card-head"><h2>Windows Update</h2>${can("rmm.patch.approve") ? `<a class="btn btn-ghost btn-sm" href="#/rmm/updates?kunde=${cid}">Updates dieses Kunden</a>` : ""}</header>
        <dl class="facts">
          <div><dt>Modus</dt><dd>${escapeHtml(policyValueText(settings.patchMode, forCustomer.patchMode))}</dd></div>
          <div><dt>Notbremse</dt><dd>${brake ? `<span class="st-text st-crit"><span aria-hidden="true">✕</span> gezogen${brake.scope === "global" ? " (für alle Kunden)" : brake.where ? ` (${escapeHtml(brake.where)})` : ""}</span>` : `<span class="st-text st-ok"><span aria-hidden="true">✓</span> nicht gezogen</span>`}</dd></div>
          <div><dt>Ausstehend</dt><dd>${s.patchPending ? plural(s.patchPending, "Update", "Updates") + " (Gerät × Update)" : "keine"}</dd></div>
          <div><dt>Zurückgehalten</dt><dd>${s.patchHolds ? plural(s.patchHolds, "Update", "Updates") : "keins"}</dd></div>
        </dl>
      </section>
      <section class="dash-card">
        <header class="dash-card-head"><h2>Wartungsfenster</h2><a class="btn btn-ghost btn-sm" href="#/rmm/wartung?kunde=${cid}">Wartungsfenster dieses Kunden</a></header>
        <p class="m-0">${s.maintenanceActive ? `<span class="st-text st-warn"><span aria-hidden="true">!</span> ${plural(s.maintenanceActive, "Fenster aktiv", "Fenster aktiv")} — Alarme ruhen dort</span>` : "Keins aktiv."}${s.maintenanceSeries ? ` ${plural(s.maintenanceSeries, "Serie läuft", "Serien laufen")}.` : ""}</p>
      </section>
    </div>
    <section class="dash-card mt-4" id="rmm-sec-swupdates"></section>
    <section class="dash-card mt-4" id="rmm-sec-backup"></section>
    <section class="dash-card mt-4" id="rmm-sec-av"></section>
    <section class="dash-card mt-4" id="rmm-sec-notaus">
      <header class="dash-card-head"><h2>Notaus des Kunden</h2></header>
      <p class="mt-0 mb-3 mx-0 text-sm measure muted">Hält die Befehle, die Automatik oder die Updates nur bei diesem Kunden, einem Standort oder einem Gerät an. Ein AUS auf irgendeiner Ebene gewinnt immer. Auslösen darf, wer das Recht „Feature Flags“ hat, die Patch-Notbremse auch mit dem Recht „Updates freigeben“; lösen darf nur, wer zusätzlich „Notaus lösen“ hat. Für alle Kunden: <a href="#/rmm/flags">Funktionsschalter und Notaus</a>.</p>
      <ul class="rel-list">${(s.customerFlags || []).map((f) => {
        const def = RMM_KILL_SWITCH_LABELS[f.flag] || { label: f.flag, help: "" };
        const st = rmmCustomerStopState(f.flag, f, s.stops);
        // Patch-Notbremse ziehen auch mit rmm.patch.approve, lösen überall nur mit rmm.notaus.loesen.
        const mayPullThis = mayFlags || (f.flag === "patch_rollout" && can("rmm.patch.approve"));
        const btn = !mayPullThis ? ""
          : st.ownOff
            ? (mayRelease ? `<button type="button" class="btn btn-secondary btn-sm" data-flag-release="${escapeHtml(f.flag)}" data-flag-id="${f.id}">Lösen …</button>` : `<span class="text-xs muted">Lösen darf nur, wer „Notaus lösen“ hat.</span>`)
            : `<button type="button" class="btn btn-danger btn-sm" data-flag-trigger="${escapeHtml(f.flag)}">Auslösen …</button>`;
        return `<li class="gap-3 flex-wrap rel-item">
          <span><strong>${escapeHtml(def.label)}</strong><div class="text-xs muted">${escapeHtml(def.help)}</div></span>
          <span>${st.html}</span>
          <span class="ml-auto">${btn}</span></li>`;
      }).join("")}</ul>
      ${rmmPartStopsHtml(partStops, { mayFlags, mayRelease, locations, devices: (gdList && gdList.items) || [] })}
    </section>
    <div class="mt-4" id="rmm-bedenkzeit"></div>
    ${onlyRows.length ? `<section class="card mt-4" id="rmm-sec-kunde">
      <h2 class="mt-0">Nur für diesen Kunden</h2>
      <p class="mt-0 muted">Kundeneigene Einträge. Bearbeitet wird in den RMM-Einstellungen; der Link öffnet sie gefiltert auf diesen Kunden.</p>
      <dl class="facts">${onlyRows.map((r) => `<div><dt><a href="${r.href}">${escapeHtml(r.label)}</a></dt><dd>${r.text}</dd></div>`).join("")}</dl>
    </section>` : ""}`;

  const reload = () => renderCustomerRmmSettings(cid);
  // D5: Standort-/Geräte-Notaus lösen (Zeile löschen) bzw. auslösen (PUT mit enabled:false).
  view.querySelectorAll("[data-part-release]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`${btn.dataset.label} lösen?

Danach gilt wieder, was für den Kunden und global eingestellt ist.`, { title: "Notaus", confirmLabel: "Lösen" })) return;
    btn.disabled = true;
    try { await api(`/api/rmm/flags/${encodeURIComponent(btn.dataset.partRelease)}`, { method: "DELETE" }); await reload(); }
    catch (err) { btn.disabled = false; stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
  }));
  view.querySelector("#part-stop-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const [scope, id] = String(e.target.querySelector("#part-stop-target").value).split(":");
    const flag = e.target.querySelector("#part-stop-flag").value;
    if (!scope || !id) return;
    const def = RMM_KILL_SWITCH_LABELS[flag] || { label: flag, help: "" };
    const name = e.target.querySelector("#part-stop-target").selectedOptions[0].textContent;
    if (!await stackDialog.confirm(`${def.label} für ${name} auslösen?

${def.help}`, { title: "Notaus", confirmLabel: "Auslösen", danger: true })) return;
    try {
      await api("/api/rmm/flags", { method: "PUT", body: JSON.stringify({ flag, scope, scope_id: Number(id), enabled: false }) });
      await reload();
    } catch (err) { stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
  });
  // Noch keine Richtlinie: „Richtlinie anlegen" mit Vorlagen (rmm-tools-ui.js rmmPolicyWizard), das
  // Ziel steht schon fest. Sonst der Editor mit „geerbt von …" je Feld.
  // Editor der Kundenrichtlinie, auch direkt auf dem Reiter „Soll-Vorgaben“ (Abschnitt Grundschutz). Ohne
  // eigene Kundenrichtlinie legt Speichern sie an (Einstellungen leer, nur Vorgaben).
  const editCustomerLayer = (startTab = "einstellungen") => rmmEditPolicyLayer({
    title: `Richtlinie für ${customer.name}`, scope: "customer", ref: { customerId: cid }, target: `den Kunden ${customer.name}`,
    current: custOwn, inherited: policyResolve(settings, globalLayer ? [globalLayer] : []), settings, removable: Boolean(custRow),
    rules: custRow && Array.isArray(custRow.rules) ? custRow.rules : [], rulesAbove: globalLayer ? [globalLayer] : [], ruleCatalog: data, startTab,
  });
  view.querySelector("[data-edit-customer]")?.addEventListener("click", async () => {
    const saved = custRow
      ? await editCustomerLayer()
      : await rmmPolicyWizard({ catalog: data, rows: data.items, preset: { scope: "customer", customerId: cid, customerName: customer.name } });
    if (saved) reload();
  });
  view.querySelectorAll("[data-edit-location]").forEach((btn) => btn.addEventListener("click", async () => {
    const l = locations.find((x) => String(x.id) === btn.dataset.editLocation);
    const r = locRows.find((p) => p.location_id === l.id);
    const saved = r
      ? await rmmEditPolicyLayer({
        title: `Richtlinie für Standort ${l.name}`, scope: "location", ref: { locationId: l.id }, target: `den Standort ${l.name}`,
        current: r.settings || {}, inherited: policyResolve(settings, [globalLayer, custLayer].filter(Boolean)), settings, removable: true,
        rules: Array.isArray(r.rules) ? r.rules : [], rulesAbove: [globalLayer, custLayer].filter(Boolean), ruleCatalog: data,
      })
      : await rmmPolicyWizard({ catalog: data, rows: data.items, preset: { scope: "location", customerId: cid, customerName: customer.name, locationId: l.id, locationName: l.name } });
    if (saved) reload();
  }));
  // Notaus des Kunden: Auslösen = PUT mit enabled:false auf der Kundenebene, Lösen = die Kundenzeile
  // entfernen (der Server verlangt dafür „Notaus lösen", rmm.notaus.loesen). Immer mit Rückfrage.
  view.querySelectorAll("[data-flag-trigger]").forEach((btn) => btn.addEventListener("click", async () => {
    const def = RMM_KILL_SWITCH_LABELS[btn.dataset.flagTrigger] || { label: btn.dataset.flagTrigger, help: "" };
    if (!await stackDialog.confirm(`${def.label} für „${customer.name}" auslösen?\n\n${def.help}`, { title: "Notaus des Kunden", confirmLabel: "Auslösen", danger: true })) return;
    btn.disabled = true;
    try {
      await api("/api/rmm/flags", { method: "PUT", body: JSON.stringify({ flag: btn.dataset.flagTrigger, scope: "customer", scope_id: cid, enabled: false }) });
      await reload();
    } catch (err) { btn.disabled = false; stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
  }));
  view.querySelectorAll("[data-flag-release]").forEach((btn) => btn.addEventListener("click", async () => {
    const def = RMM_KILL_SWITCH_LABELS[btn.dataset.flagRelease] || { label: btn.dataset.flagRelease };
    if (!await stackDialog.confirm(`${def.label} bei „${customer.name}" lösen?\n\nDanach gilt wieder, was global bzw. je Standort/Gerät eingestellt ist.`, { title: "Notaus des Kunden", confirmLabel: "Lösen" })) return;
    btn.disabled = true;
    try {
      await api(`/api/rmm/flags/${encodeURIComponent(btn.dataset.flagId)}`, { method: "DELETE" });
      await reload();
    } catch (err) { btn.disabled = false; stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
  }));
  // Installation (vorher Karte auf dem Kunden-Dashboard).
  wireAgentCard(cid, locations, reload);
  // Bedenkzeit je Kunde (rmm-hold-ui.js) — lädt nach, die Seite wartet nicht darauf.
  mountBedenkzeitCard(document.getElementById("rmm-bedenkzeit"), cid);
  // Software-Updates (rmm-swupdates-ui.js, Welle 1) — lädt ebenfalls nach.
  mountSwUpdates(document.getElementById("rmm-sec-swupdates"), cid);
  // Datensicherung (rmm-backup-ui.js, Welle 2) — lädt ebenfalls nach.
  mountBackups(document.getElementById("rmm-sec-backup"), cid);
  // Virenschutz (rmm-av-ui.js, Welle 4) — lädt ebenfalls nach.
  mountAv(document.getElementById("rmm-sec-av"), cid);
  // Grundschutz (grundschutz-ui.js, Paket G2) — lädt ebenfalls nach; „Soll-Vorgaben bearbeiten …“ öffnet
  // den Editor der Kundenrichtlinie auf dem Reiter „Soll-Vorgaben“.
  if (typeof mountGrundschutz === "function") {
    mountGrundschutz(document.getElementById("rmm-sec-grundschutz"), cid, {
      onEdit: async () => { if (await editCustomerLayer("soll")) reload(); },
    });
  }
}
