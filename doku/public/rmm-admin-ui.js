// rmm-admin-ui.js — RMM › Globale RMM-Einstellungen (Portal, Nutzerwunsch 2026-09-28; bis zum
// Navigations-Umbau Welle 2 „RMM-Verwaltung", bis zum Auftrag doku-rmm 2026-09-29 „Konfiguration" —
// „Konfiguration meint eigentlich die globalen Einstellungen"; die Adresse #/rmm/konfiguration bleibt).
//
// „Die Einstellungen sind so verstreut": alles Einstellbare des RMM hängt unter dem Reiter
// Konfiguration — links eine Seitenleiste mit allen Bereichen, rechts der Bereich. Die Bereiche sind
// die bestehenden Seiten (Richtlinien, Checks, Softwarekatalog …); sie bekommen die Leiste von
// außen, genau wie die Reiterleiste (withRmmTabs), und brauchen dafür keine eigene Änderung.
//
// Seit Welle 2 ohne Kundenwähler und ohne Kundenseiten: was nur für einen Kunden gilt, steht beim
// Kunden (Reiter RMM-Einstellungen, renderCustomerRmmSettings unten). Von dort öffnen die Links
// „Nur für diesen Kunden" die Bereiche hier mit ?kunde=<id> (Filter, s. rmmAdminApplyCustomerFilter).

// Gruppen und Reihenfolge laut Spec (2026-09-28-navigation-design.md, „Konfiguration"); die
// can()-Bedingungen je Eintrag sind unverändert aus der früheren Verwaltung übernommen.
const RMM_ADMIN_SECTIONS = () => [
  { title: "", items: [{ key: "start", label: "Überblick", href: "#/rmm/konfiguration" }] },
  { title: "Regeln", items: [
    { key: "richtlinien", label: "Richtlinien", href: "#/rmm/richtlinien", count: (s) => s.policy.customers + s.policy.locations + s.policy.devices + s.policy.roles },
    can("rmm.checks.edit") && { key: "checks", label: "Checks und Vorlagen", href: "#/rmm/checks", count: (s) => s.checks.global + s.checks.customers },
    can("rmm.notifications.edit") && { key: "benachrichtigungen", label: "Benachrichtigungen", href: "#/rmm/benachrichtigungen", count: (s) => s.notifications.global + s.notifications.customers },
    { key: "wartung", label: "Wartungsfenster", href: "#/rmm/wartung", count: (s) => s.maintenanceActive },
  ] },
  { title: "Software", items: [
    can("rmm.software.read") && { key: "software", label: "Softwarekatalog", href: "#/rmm/software", count: (s) => s.software.global + s.software.customers },
    can("rmm.patch.approve") && { key: "updates", label: "Windows Update", href: "#/rmm/updates" },
  ] },
  { title: "Automatisierung", items: [
    (can("rmm.script.run") || can("rmm.scripts.edit")) && { key: "skripte", label: "Skripte und Bibliothek", href: "#/rmm/skripte", count: (s) => s.scripts.global + s.scripts.customers },
    can("rmm.jobs.edit") && { key: "jobs", label: "Jobs", href: "#/rmm/jobs", count: (s) => s.jobs.enabled },
    // Automatik-Regeln (Paket P5): lesen mit rmm.view, ändern mit rmm.automation.edit (der Server prüft).
    { key: "automatik", label: "Automatik", href: "#/rmm/automatik" },
    // Signierte Befehle (Paket H2): eigene WebAuthn-Schlüssel, für Admins die Vertrauensliste (rmm-signing-ui.js).
    can("rmm.script.run") && { key: "signierschluessel", label: "Signierschlüssel", href: "#/rmm/signierschluessel" },
  ] },
  { title: "Agent", items: [
    { key: "agenten", label: "Freigaben und Lebenszyklus", href: "#/rmm/agenten", count: (s) => s.agents.pending },
    can("rmm.versions.edit") && { key: "agent-versionen", label: "Agent-Versionen", href: "#/rmm/agent-versionen" },
    can("rmm.checks.edit") && { key: "gruppen", label: "Gerätegruppen", href: "#/rmm/gruppen", count: (s) => s.groups.global + s.groups.customers },
    can("rmm.flags.edit") && { key: "flags", label: "Funktionsschalter und Notaus", href: "#/rmm/flags", count: (s) => s.stops.length },
  ] },
  { title: "Berichte", items: [
    { key: "monatsberichte", label: "Monatsberichte", href: "#/rmm/monatsberichte" },
  ] },
].map((g) => ({ ...g, items: g.items.filter(Boolean) })).filter((g) => g.items.length);

let rmmAdminActive = null;           // Schlüssel des aktiven Eintrags, null = keine Konfigurationsseite
let rmmAdminObserver = null;
let rmmAdminSummary = { at: 0, data: null };
let rmmAdminNavEl = null;            // zuletzt gebaute Leiste, wiederverwendet beim Neuzeichnen
let rmmAdminNavKey = "";

function rmmAdminNavHtml() {
  const link = (key, label, href, count = "") => `<a class="side-nav-link" href="${href}"${key === rmmAdminActive ? ' aria-current="page"' : ""} data-nav="${key}">${escapeHtml(label)}<span class="side-nav-count">${count}</span></a>`;
  return `<nav class="side-nav" aria-label="Globale RMM-Einstellungen">
    ${RMM_ADMIN_SECTIONS().map((g) => `<div class="side-nav-group">${g.title ? `<p class="side-nav-title">${escapeHtml(g.title)}</p>` : ""}
      ${g.items.map((i) => link(i.key, i.label, i.href)).join("")}</div>`).join("")}
  </nav>`;
}

// Zähler in der Leiste nachtragen, sobald der Stand da ist (höchstens einmal je Minute geladen).
async function rmmAdminLoadSummary() {
  if (Date.now() - rmmAdminSummary.at >= 60000 || !rmmAdminSummary.data) {
    rmmAdminSummary = { at: Date.now(), data: await api("/api/rmm/admin/summary") };
  }
  return rmmAdminSummary.data;
}
async function rmmAdminFillCounts(nav) {
  let s;
  try { s = await rmmAdminLoadSummary(); } catch { return; }
  for (const g of RMM_ADMIN_SECTIONS()) for (const i of g.items) {
    if (!i.count) continue;
    const el = nav.querySelector(`[data-nav="${i.key}"] .side-nav-count`);
    const v = i.count(s);
    if (el) el.textContent = v ? String(v) : "";
  }
}

// Kopf und Reiter bleiben oben über der ganzen Breite (Playbook: Reiter direkt unter dem Kopf);
// alles andere wandert in die rechte Spalte. Läuft nach jedem Neuzeichnen der Seite erneut.
function ensureRmmAdmin() {
  if (!rmmAdminActive || !window.location.hash.startsWith("#/rmm")) return;
  // Ohne RMM-Recht gibt es keine Navigationsliste (die Route zeigt die Sperrseite, Abnahme H6).
  if (!can("rmm.view")) return;
  let layout = view.querySelector(":scope > .side-nav-layout.rmm-admin");
  const stray = [...view.children].filter((el) => !el.matches(".view-header, .rmm-tabs, .side-nav-layout.rmm-admin"));
  if (!layout) {
    // Zeichnet eine Seite sich neu (Filter, Aktualisieren), bleibt die Leiste dieselbe — samt
    // Auswahl und Zählern, ohne erneutes Laden.
    const key = String(rmmAdminActive);
    view.insertAdjacentHTML("beforeend", `<div class="side-nav-layout rmm-admin"><div class="side-nav-main"></div></div>`);
    layout = view.lastElementChild;
    if (rmmAdminNavEl && rmmAdminNavKey === key) {
      layout.prepend(rmmAdminNavEl);
    } else {
      layout.insertAdjacentHTML("afterbegin", rmmAdminNavHtml());
      rmmAdminNavEl = layout.querySelector(".side-nav");
      rmmAdminNavKey = key;
      rmmAdminFillCounts(rmmAdminNavEl);
    }
  }
  if (stray.length) layout.querySelector(".side-nav-main").append(...stray);
}

// --- Kundenfilter ?kunde=<id> (Navigations-Umbau Welle 2) ----------------------------------------
//
// Kunde › RMM-Einstellungen › „Nur für diesen Kunden" öffnet die Konfigurationsseiten mit
// ?kunde=<id>. Die Seiten selbst bleiben unverändert (Global Constraint 5); sie markieren nur ihre
// Zeilen mit data-customer-id (leer = global). Hier werden Zeilen anderer Kunden UND globale
// ausgeblendet, darüber steht „gefiltert auf <Kunde> · Filter entfernen". Ein eigener Beobachter
// (subtree), weil manche Seiten nur Teile neu zeichnen (Reiter, Nachladen).
let rmmAdminKunde = null;            // {id, name} aus ?kunde=, null = kein Filter
let rmmAdminKundeObserver = null;

function rmmAdminApplyCustomerFilter() {
  if (!rmmAdminKunde || !rmmAdminActive) return;
  const main = view.querySelector(".rmm-admin .side-nav-main");
  if (!main) return;
  const want = String(rmmAdminKunde.id);
  const rows = [...main.querySelectorAll("[data-customer-id]")];
  let shown = 0;
  for (const r of rows) {
    const keep = r.getAttribute("data-customer-id") === want;
    if (keep) shown += 1;
    if (r.hidden === keep) r.hidden = !keep;
  }
  // Review Welle 2 M4: Karten/Abschnitte, deren Zeilen alle ausgeblendet sind, ebenfalls ausblenden
  // (z. B. Skript-Kategorien ohne kundeneigenes Skript).
  for (const sec of main.querySelectorAll("section")) {
    const own = [...sec.querySelectorAll("[data-customer-id]")];
    if (!own.length) continue;
    const empty = own.every((r) => r.hidden);
    if (sec.hidden !== empty) sec.hidden = empty;
  }
  let hint = main.querySelector(":scope > [data-kunde-filter]");
  const text = rows.length && shown === 0
    ? "keine kundeneigenen Einträge"
    : `${rows.length ? `${shown} von ${rows.length} Einträgen · ` : ""}nur Einträge dieses Kunden`;
  if (!hint) {
    const path = window.location.hash.split("?")[0];
    main.insertAdjacentHTML("afterbegin", `<div class="callout mb-4" role="status" data-kunde-filter><p><span aria-hidden="true">i</span>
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
  const section = RMM_ADMIN_SECTIONS().flatMap((g) => g.items).find((i) => i && i.key === key);
  if (section && key !== "start") setHeaderPath(["RMM", "#/rmm"], ["Konfiguration", "#/rmm/konfiguration"], section.label);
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
  view.innerHTML = loadingHtml("Lädt Globale RMM-Einstellungen …");
  setHeaderPath(["RMM", "#/rmm"], "Globale RMM-Einstellungen");
  rmmAdminSummary.at = 0;
  const s = await rmmAdminLoadSummary();
  const p = s.policy;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const own = (o, word) => `${o.global} global${o.customers ? `, ${o.customers} kundeneigen bei ${plural(o.customer_count, "Kunde", "Kunden")}` : ""}${word ? ` ${word}` : ""}`;
  const row = (key, label, href, text) => {
    const item = RMM_ADMIN_SECTIONS().flatMap((g) => g.items).find((i) => i.key === key);
    if (!item && key !== "always") return "";
    return `<div><dt><a href="${href}">${escapeHtml(label)}</a></dt><dd>${text}</dd></div>`;
  };
  const card = (title, rows) => {
    const body = rows.filter(Boolean).join("");
    return body ? `<section class="dash-card"><header class="dash-card-head"><h2>${escapeHtml(title)}</h2></header><dl class="facts">${body}</dl></section>` : "";
  };

  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Globale RMM-Einstellungen</h1>
        <p class="measure muted">Was für alle Kunden gilt, links nach Bereichen. Was nur für einen Kunden gilt, steht beim Kunden im Reiter RMM-Einstellungen.</p></div>
    </div>
    ${rmmAdminGuideHtml(s)}
    <section class="card mt-4">
      <h2 class="mt-0">Zustand</h2>
      <div class="kpi-grid">
        ${kpiTileHtml({ label: "Fernwartung (global)", value: rmmAdminLevelText(p.level), sub: p.customers ? `${plural(p.customers, "Kunde hat", "Kunden haben")} eine eigene Richtlinie` : "kein Kunde weicht ab", href: "#/rmm/richtlinien" })}
        ${kpiTileHtml({ label: s.stops.length ? "Angehalten" : "Befehle und Updates", value: s.stops.length ? String(s.stops.length) : "laufen", sub: s.stops.length ? rmmAdminStopsText(s.stops) : "kein Notaus, keine Notbremse", tone: s.stops.length ? "danger" : "ok", href: rmmAdminStopHref(s.stops) })}
        ${kpiTileHtml({ label: "Warten auf Freigabe", value: String(s.agents.pending), sub: `${s.agents.active} Agenten aktiv${s.agents.quarantined ? `, ${s.agents.quarantined} in Quarantäne` : ""}`, tone: s.agents.pending ? "warn" : "", href: "#/rmm/agenten" })}
        ${kpiTileHtml({ label: "Wartungsfenster aktiv", value: String(s.maintenanceActive), sub: s.maintenanceActive ? `Alarme ruhen dort${s.maintenanceSeries ? ` · ${plural(s.maintenanceSeries, "Serie", "Serien")}` : ""}` : s.maintenanceSeries ? plural(s.maintenanceSeries, "Serie geplant", "Serien geplant") : "keins", href: "#/rmm/wartung" })}
      </div>
    </section>
    <div class="dash-grid mt-4">
      ${card("Regeln", [
        row("richtlinien", "Richtlinien", "#/rmm/richtlinien", `Global: Fernwartung <strong>${escapeHtml(rmmAdminLevelText(p.level))}</strong>, Windows Update ${escapeHtml(({ off: "nicht verwaltet", scan: "nur erkennen", approve: "nach Freigabe", auto: "automatisch" })[p.patchMode] || String(p.patchMode))}; Richtlinien für ${plural(p.roles, "Geräterolle", "Geräterollen")}, ${plural(p.customers, "Kunde", "Kunden")}, ${plural(p.locations, "Standort", "Standorte")}, ${plural(p.devices, "Gerät", "Geräte")}`),
        row("checks", "Checks und Vorlagen", "#/rmm/checks", `${own(s.checks, "aktiv")}; ${plural(s.checks.templates, "Vorlage", "Vorlagen")} im Einsatz`),
        row("benachrichtigungen", "Benachrichtigungen", "#/rmm/benachrichtigungen", s.notifications.global + s.notifications.customers ? own(s.notifications, "Regeln aktiv") : `<span class="status-warn"><span aria-hidden="true">!</span> keine Regel — Alarme gehen an niemanden</span>`),
        row("wartung", "Wartungsfenster", "#/rmm/wartung", `${s.maintenanceActive ? `${s.maintenanceActive} aktiv` : "keins aktiv"}${s.maintenanceSeries ? `, ${plural(s.maintenanceSeries, "Serie", "Serien")}` : ""}`),
      ])}
      ${card("Software", [
        row("software", "Softwarekatalog", "#/rmm/software", own(s.software, "Pakete")),
        row("updates", "Windows Update", "#/rmm/updates", `${s.stops.some((x) => x.flag === "patch_rollout") ? `<span class="status-fail"><span aria-hidden="true">✕</span> Notbremse gezogen</span>` : "Ausrollung läuft"}${s.patchHolds ? `; ${plural(s.patchHolds, "Update", "Updates")} zurückgehalten` : ""}`),
      ])}
      ${card("Automatisierung", [
        row("skripte", "Skripte und Bibliothek", "#/rmm/skripte", own(s.scripts, "Skripte")),
        row("jobs", "Jobs", "#/rmm/jobs", `${s.jobs.enabled} aktiv, ${s.jobs.scheduled} mit Zeitplan${s.jobs.paused ? `, <span class="status-warn"><span aria-hidden="true">!</span> ${s.jobs.paused} angehalten</span>` : ""}${s.jobs.nextRunAt ? `; nächster Lauf ${escapeHtml(new Date(s.jobs.nextRunAt).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }))}` : ""}`),
      ])}
      ${card("Agent", [
        row("agenten", "Freigaben und Lebenszyklus", "#/rmm/agenten", `${s.agents.active} aktiv${s.agents.pending ? `, <strong>${s.agents.pending} warten auf Freigabe</strong>` : ""}`),
        row("agent-versionen", "Agent-Versionen", "#/rmm/agent-versionen", s.agentVersions ? `empfohlen ${escapeHtml(s.agentVersions.recommended || s.agentVersions.current || "–")}, mindestens ${escapeHtml(s.agentVersions.minimum || "–")}` : "noch nichts festgelegt"),
        row("gruppen", "Gerätegruppen", "#/rmm/gruppen", own(s.groups)),
        row("flags", "Funktionsschalter und Notaus", "#/rmm/flags", s.stops.length ? `<span class="status-fail"><span aria-hidden="true">✕</span> ${escapeHtml(rmmAdminStopsText(s.stops))}</span>` : "kein Notaus"),
      ])}
    </div>`;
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
    ? `<span class="status-fail"><span aria-hidden="true">✕</span> beim Kunden ausgelöst</span>`
    : `<span class="status-ok"><span aria-hidden="true">✓</span> beim Kunden nicht ausgelöst</span>`;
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
      <span class="status-fail"><span aria-hidden="true">✕</span> ausgelöst</span>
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
      <td data-label="Woher">${policyCellHtml(originHtml(k))}</td></tr>`;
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
  const ownText = (o, word) => (o.own ? `${o.own} ${word}` : `keine eigenen ${word}`);
  const base = `#/kunden/${cid}/rmm`;
  const mayFlags = can("rmm.flags.edit");
  const partStops = ((flagState && flagState.items) || []).filter((f) => (f.scope === "location" || f.scope === "device")
    && Number(f.owner_customer_id) === cid && f.enabled === false && RMM_KILL_SWITCH_LABELS[f.flag]);
  const mayRelease = can("rmm.notaus.loesen");

  // „Nur für diesen Kunden": bearbeitet wird in der Konfiguration, die Seite öffnet dort mit
  // Kundenfilter (?kunde=). Rechte je Eintrag wie bisher (vorher Links ohne Filter).
  const onlyRows = [
    can("rmm.checks.edit") && { label: "Checks", href: `#/rmm/checks?kunde=${cid}`, text: `${ownText(s.checks, "Checks")} (dazu ${s.checks.global} globale)` },
    can("rmm.notifications.edit") && { label: "Benachrichtigungen", href: `#/rmm/benachrichtigungen?kunde=${cid}`, text: `${ownText(s.notifications, "Regeln")} (dazu ${s.notifications.global} globale)` },
    can("rmm.software.read") && { label: "Softwarekatalog", href: `#/rmm/software?kunde=${cid}`, text: ownText(s.software, "Pakete") },
    (can("rmm.script.run") || can("rmm.scripts.edit")) && { label: "Skripte", href: `#/rmm/skripte?kunde=${cid}`, text: ownText(s.scripts, "Skripte") },
    can("rmm.checks.edit") && { label: "Gerätegruppen", href: `#/rmm/gruppen?kunde=${cid}`, text: ownText(s.groups, "Gruppen") },
  ].filter(Boolean);

  view.innerHTML = `
    <div class="view-header">
      <div><h1>RMM-Einstellungen</h1>
        <p class="measure muted">Was für die Geräte dieses Kunden gilt. Was hier nicht eigens eingestellt ist, kommt aus den <a href="#/rmm/konfiguration">Globalen RMM-Einstellungen</a>.</p></div>
      <div class="view-header-actions">
        ${mayEdit ? `<button type="button" class="btn btn-primary" data-edit-customer>${custRow ? "Richtlinie bearbeiten …" : "Richtlinie anlegen …"}</button>` : ""}
      </div>
    </div>
    <section class="card">
      <h2 class="mt-0">Zustand</h2>
      <div class="kpi-grid">
        ${kpiTileHtml({ label: "Fernwartung", value: rmmAdminLevelText(s.policy.level), sub: ownCount ? `${ownCount} eigene ${ownCount === 1 ? "Einstellung" : "Einstellungen"}` : "wie die Vorgabe", href: `${base}?abschnitt=richtlinie` })}
        ${kpiTileHtml({ label: "Agenten", value: String(s.agents.active), sub: s.agents.pending ? `${s.agents.pending} warten auf Freigabe` : "keiner wartet", tone: s.agents.pending ? "warn" : "", href: `#/kunden/${cid}/geraete?filter=agent` })}
        ${kpiTileHtml({ label: "Installationspakete", value: String(s.profiles.active), sub: s.profiles.active ? "gültig" : "keins gültig — für neue Geräte eins anlegen", tone: s.profiles.active ? "" : "warn", href: `${base}?abschnitt=installation` })}
        ${kpiTileHtml({ label: s.stops.length ? "Angehalten" : "Befehle und Updates", value: s.stops.length ? String(s.stops.length) : "laufen", sub: s.stops.length ? rmmAdminStopsText(s.stops) : "kein Notaus, keine Notbremse", tone: s.stops.length ? "danger" : "ok", href: `${base}?abschnitt=notaus` })}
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
            <td data-label="Weicht ab" class="text-sm">${policyCellHtml(summary(r && r.settings))}</td>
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
          <td data-label="Weicht ab" class="text-sm">${policyCellHtml(summary(p.settings))}</td></tr>`).join("")}</tbody></table>`
        : `<div class="empty-state"><p>Kein Gerät hat eine eigene Richtlinie. Das legst du auf der Geräteseite unter Einstellungen › Richtlinie fest oder über RMM › Globale RMM-Einstellungen › Richtlinien › Richtlinie anlegen.</p></div>`}
    </section>
    <div class="mt-4">${agentCardHtml(cid, agentInfo, tokenRes.items, locations)}</div>
    <div class="dash-grid mt-4">
      <section class="dash-card" id="rmm-sec-updates">
        <header class="dash-card-head"><h2>Windows Update</h2>${can("rmm.patch.approve") ? `<a class="btn btn-ghost btn-sm" href="#/rmm/updates?kunde=${cid}">Updates dieses Kunden</a>` : ""}</header>
        <dl class="facts">
          <div><dt>Modus</dt><dd>${escapeHtml(policyValueText(settings.patchMode, forCustomer.patchMode))}</dd></div>
          <div><dt>Notbremse</dt><dd>${brake ? `<span class="status-fail"><span aria-hidden="true">✕</span> gezogen${brake.scope === "global" ? " (für alle Kunden)" : brake.where ? ` (${escapeHtml(brake.where)})` : ""}</span>` : `<span class="status-ok"><span aria-hidden="true">✓</span> nicht gezogen</span>`}</dd></div>
          <div><dt>Ausstehend</dt><dd>${s.patchPending ? plural(s.patchPending, "Update", "Updates") + " (Gerät × Update)" : "keine"}</dd></div>
          <div><dt>Zurückgehalten</dt><dd>${s.patchHolds ? plural(s.patchHolds, "Update", "Updates") : "keins"}</dd></div>
        </dl>
      </section>
      <section class="dash-card">
        <header class="dash-card-head"><h2>Wartungsfenster</h2><a class="btn btn-ghost btn-sm" href="#/rmm/wartung?kunde=${cid}">Wartungsfenster dieses Kunden</a></header>
        <p class="m-0">${s.maintenanceActive ? `<span class="status-warn"><span aria-hidden="true">!</span> ${plural(s.maintenanceActive, "Fenster aktiv", "Fenster aktiv")} — Alarme ruhen dort</span>` : "Keins aktiv."}${s.maintenanceSeries ? ` ${plural(s.maintenanceSeries, "Serie läuft", "Serien laufen")}.` : ""}</p>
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
      <p class="mt-0 muted">Kundeneigene Einträge. Bearbeitet wird in den Globalen RMM-Einstellungen; der Link öffnet sie gefiltert auf diesen Kunden.</p>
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
