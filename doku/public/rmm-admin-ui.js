// rmm-admin-ui.js — RMM-Verwaltung (Portal, Nutzerwunsch 2026-09-28).
//
// „Die Einstellungen sind so verstreut": alles Einstellbare des RMM hängt jetzt unter dem Reiter
// Verwaltung — links eine Seitenleiste mit allen Bereichen, rechts der Bereich. Die Bereiche sind
// die bestehenden Seiten (Richtlinien, Checks, Softwarekatalog …); sie bekommen die Leiste von
// außen, genau wie die Reiterleiste (withRmmTabs), und brauchen dafür keine eigene Änderung.
//
// Dazu zwei neue Seiten: der Überblick (#/rmm/verwaltung, Stand jedes Bereichs) und die Seite
// eines Kunden (#/rmm/verwaltung/kunde/:id: seine Richtlinie, Standorte, Ausnahmen, Installation,
// Notbremse, Bedenkzeit). Der Kundenwähler oben in der Leiste merkt sich den Kunden, solange man
// in der Verwaltung blättert.

const RMM_ADMIN_SECTIONS = () => [
  { title: "", items: [{ key: "start", label: "Überblick", href: "#/rmm/verwaltung" }] },
  { title: "Richtlinien", items: [
    { key: "richtlinien", label: "Richtlinien", href: "#/rmm/richtlinien", count: (s) => s.policy.customers + s.policy.locations + s.policy.devices + s.policy.roles },
  ] },
  { title: "Überwachung", items: [
    can("rmm.checks.edit") && { key: "checks", label: "Checks und Vorlagen", href: "#/rmm/checks", count: (s) => s.checks.global + s.checks.customers },
    can("rmm.notifications.edit") && { key: "benachrichtigungen", label: "Benachrichtigungen", href: "#/rmm/benachrichtigungen", count: (s) => s.notifications.global + s.notifications.customers },
    { key: "wartung", label: "Wartungsfenster", href: "#/rmm/wartung", count: (s) => s.maintenanceActive },
    can("rmm.checks.edit") && { key: "gruppen", label: "Gerätegruppen", href: "#/rmm/gruppen", count: (s) => s.groups.global + s.groups.customers },
  ] },
  { title: "Software und Updates", items: [
    can("rmm.software.read") && { key: "software", label: "Softwarekatalog", href: "#/rmm/software", count: (s) => s.software.global + s.software.customers },
    can("rmm.patch.approve") && { key: "updates", label: "Windows Update", href: "#/rmm/updates" },
  ] },
  { title: "Automatisierung", items: [
    (can("rmm.script.run") || can("rmm.scripts.edit")) && { key: "skripte", label: "Skripte und Bibliothek", href: "#/rmm/skripte", count: (s) => s.scripts.global + s.scripts.customers },
    can("rmm.jobs.edit") && { key: "jobs", label: "Jobs", href: "#/rmm/jobs", count: (s) => s.jobs.enabled },
  ] },
  { title: "Agent", items: [
    { key: "agenten", label: "Lebenszyklus und Freigaben", href: "#/rmm/agenten", count: (s) => s.agents.pending },
    can("rmm.versions.edit") && { key: "agent-versionen", label: "Agent-Versionen", href: "#/rmm/agent-versionen" },
    can("rmm.flags.edit") && { key: "flags", label: "Feature Flags und Notaus", href: "#/rmm/flags", count: (s) => s.stops.length },
  ] },
  { title: "Berichte", items: [
    { key: "monatsberichte", label: "Monatsberichte", href: "#/rmm/monatsberichte" },
  ] },
].map((g) => ({ ...g, items: g.items.filter(Boolean) })).filter((g) => g.items.length);

let rmmAdminActive = null;           // Schlüssel des aktiven Eintrags, null = keine Verwaltungsseite
let rmmAdminCustomer = null;         // {id, name} — gewählter Kunde, bleibt beim Blättern
let rmmAdminObserver = null;
let rmmAdminCustomers = null;        // Kundenliste für den Wähler (einmal je Sitzung)
let rmmAdminSummary = { at: 0, customerId: undefined, data: null };
let rmmAdminNavEl = null;            // zuletzt gebaute Leiste, wiederverwendet beim Neuzeichnen
let rmmAdminNavKey = "";

function rmmAdminNavHtml() {
  const c = rmmAdminCustomer;
  const link = (key, label, href, count = "") => `<a class="side-nav-link" href="${href}"${key === rmmAdminActive ? ' aria-current="page"' : ""} data-nav="${key}">${escapeHtml(label)}<span class="side-nav-count">${count}</span></a>`;
  const customerOptions = (rmmAdminCustomers || [])
    .map((k) => `<option value="${k.id}"${c && c.id === k.id ? " selected" : ""}>${escapeHtml(k.name)}</option>`).join("");
  return `<nav class="side-nav" aria-label="RMM-Verwaltung">
    <div class="field"><label for="rmm-admin-customer" class="sr-only">Kunde</label>
      <select id="rmm-admin-customer"><option value="">Alle Kunden</option>${customerOptions}</select></div>
    ${c ? `<div class="side-nav-group"><p class="side-nav-title">${escapeHtml(c.name)}</p>
      ${link("kunde", "Einstellungen des Kunden", `#/rmm/verwaltung/kunde/${c.id}`)}
      ${link("kunde-agenten", "Agenten und Installation", `#/rmm/verwaltung/kunde/${c.id}/agenten`)}
      ${link("kunde-geraete", "Geräte", `#/rmm/geraete?zustand=&kunde=${c.id}`)}
    </div>` : ""}
    ${RMM_ADMIN_SECTIONS().map((g) => `<div class="side-nav-group">${g.title ? `<p class="side-nav-title">${c ? `${escapeHtml(g.title)} (alle Kunden)` : escapeHtml(g.title)}</p>` : ""}
      ${g.items.map((i) => link(i.key, i.label, i.href)).join("")}</div>`).join("")}
  </nav>`;
}

// Zähler in der Leiste nachtragen, sobald der Stand da ist (höchstens einmal je Minute geladen).
async function rmmAdminLoadSummary(customerId = null) {
  const fresh = Date.now() - rmmAdminSummary.at < 60000 && rmmAdminSummary.customerId === customerId;
  if (!fresh) {
    rmmAdminSummary = { at: Date.now(), customerId, data: await api(`/api/rmm/admin/summary${customerId ? `?customerId=${customerId}` : ""}`) };
  }
  return rmmAdminSummary.data;
}
async function rmmAdminFillCounts(nav) {
  let s;
  try { s = await rmmAdminLoadSummary(null); } catch { return; }
  for (const g of RMM_ADMIN_SECTIONS()) for (const i of g.items) {
    if (!i.count) continue;
    const el = nav.querySelector(`[data-nav="${i.key}"] .side-nav-count`);
    const v = i.count(s);
    if (el) el.textContent = v ? String(v) : "";
  }
}

function rmmAdminWireNav(nav) {
  nav.querySelector("#rmm-admin-customer").addEventListener("change", (e) => {
    const id = Number(e.target.value);
    if (!id) {
      rmmAdminCustomer = null;
      window.location.hash = "/rmm/verwaltung";
      return;
    }
    const k = (rmmAdminCustomers || []).find((x) => x.id === id);
    rmmAdminCustomer = { id, name: k ? k.name : `Kunde ${id}` };
    window.location.hash = `/rmm/verwaltung/kunde/${id}`;
  });
  rmmAdminFillCounts(nav);
}

// Kopf und Reiter bleiben oben über der ganzen Breite (Playbook: Reiter direkt unter dem Kopf);
// alles andere wandert in die rechte Spalte. Läuft nach jedem Neuzeichnen der Seite erneut.
function ensureRmmAdmin() {
  if (!rmmAdminActive || !window.location.hash.startsWith("#/rmm")) return;
  let layout = view.querySelector(":scope > .side-nav-layout.rmm-admin");
  const stray = [...view.children].filter((el) => !el.matches(".view-header, .rmm-tabs, .side-nav-layout.rmm-admin"));
  if (!layout) {
    // Zeichnet eine Seite sich neu (Filter, Aktualisieren), bleibt die Leiste dieselbe — samt
    // Auswahl und Zählern, ohne erneutes Laden.
    const key = `${rmmAdminActive}|${rmmAdminCustomer ? rmmAdminCustomer.id : ""}|${rmmAdminCustomers ? rmmAdminCustomers.length : -1}`;
    view.insertAdjacentHTML("beforeend", `<div class="side-nav-layout rmm-admin"><div class="side-nav-main"></div></div>`);
    layout = view.lastElementChild;
    if (rmmAdminNavEl && rmmAdminNavKey === key) {
      layout.prepend(rmmAdminNavEl);
    } else {
      layout.insertAdjacentHTML("afterbegin", rmmAdminNavHtml());
      rmmAdminNavEl = layout.querySelector(".side-nav");
      rmmAdminNavKey = key;
      rmmAdminWireNav(rmmAdminNavEl);
    }
  }
  if (stray.length) layout.querySelector(".side-nav-main").append(...stray);
}

function withRmmAdmin(key, rendering) {
  const out = withRmmTabs("verwaltung", rendering);
  rmmAdminActive = key;
  if (!rmmAdminObserver) {
    rmmAdminObserver = new MutationObserver(ensureRmmAdmin);
    rmmAdminObserver.observe(view, { childList: true });
  }
  if (!rmmAdminCustomers) {
    api("/api/customers").then(({ customers }) => {
      rmmAdminCustomers = (customers || []).filter((k) => k.active !== false).map((k) => ({ id: k.id, name: k.name }));
      if (rmmAdminCustomer) {
        const k = rmmAdminCustomers.find((x) => x.id === rmmAdminCustomer.id);
        rmmAdminCustomer = k ? { id: k.id, name: k.name } : null;
      }
      rmmAdminNavKey = "";           // Liste da: Leiste mit Kundenwähler neu bauen
      const nav = view.querySelector(".rmm-admin .side-nav");
      if (nav) {
        nav.outerHTML = rmmAdminNavHtml();
        rmmAdminNavEl = view.querySelector(".rmm-admin .side-nav");
        rmmAdminNavKey = `${rmmAdminActive}|${rmmAdminCustomer ? rmmAdminCustomer.id : ""}|${rmmAdminCustomers.length}`;
        rmmAdminWireNav(rmmAdminNavEl);
      }
    }).catch(() => { rmmAdminCustomers = []; });
  }
  ensureRmmAdmin();
  return out.then((result) => { ensureRmmAdmin(); return result; });
}

// Kunde aus der Adresse übernehmen (Seiten unter #/rmm/verwaltung/kunde/:id). Der Name kommt aus
// der Kundenliste, sobald sie da ist.
function rmmAdminSelectCustomer(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return;
  if (rmmAdminCustomer && rmmAdminCustomer.id === n) return;
  // Liste schon da: nur bekannte Kunden (sonst bliebe eine Gruppe mit toten Links stehen).
  if (rmmAdminCustomers && !rmmAdminCustomers.some((x) => x.id === n)) return;
  const k = (rmmAdminCustomers || []).find((x) => x.id === n);
  rmmAdminCustomer = { id: n, name: k ? k.name : "Kunde" };
}

// --- Überblick (#/rmm/verwaltung) ----------------------------------------------------------------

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
  return can("rmm.patch.approve") ? "#/rmm/updates" : "#/rmm/verwaltung";
}

function rmmAdminLevelText(level) {
  return { restricted: "Eingeschränkt", standard: "Standard", full: "Voll", custom: "Individuell" }[level] || level;
}

async function renderRmmAdmin() {
  rmmAdminCustomer = null;
  view.innerHTML = loadingHtml("Lädt Verwaltung …");
  setHeaderPath(["RMM", "#/rmm"], "Verwaltung");
  rmmAdminSummary.at = 0;
  const s = await rmmAdminLoadSummary(null);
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
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Verwaltung</h1>
        <p class="measure muted">Alle Einstellungen des RMM an einer Stelle. Links die Bereiche; oben in der Leiste ein Kunde, um zu sehen und zu ändern, was nur für ihn gilt.</p></div>
    </div>
    <section class="card">
      <h2 class="mt-0">Zustand</h2>
      <div class="kpi-grid">
        ${kpiTileHtml({ label: "Fernwartung (Vorgabe)", value: rmmAdminLevelText(p.level), sub: p.customers ? `${plural(p.customers, "Kunde weicht", "Kunden weichen")} ab` : "kein Kunde weicht ab", href: "#/rmm/richtlinien" })}
        ${kpiTileHtml({ label: s.stops.length ? "Angehalten" : "Befehle und Updates", value: s.stops.length ? String(s.stops.length) : "laufen", sub: s.stops.length ? rmmAdminStopsText(s.stops) : "kein Notaus, keine Notbremse", tone: s.stops.length ? "danger" : "ok", href: rmmAdminStopHref(s.stops) })}
        ${kpiTileHtml({ label: "Warten auf Freigabe", value: String(s.agents.pending), sub: `${s.agents.active} Agenten aktiv${s.agents.quarantined ? `, ${s.agents.quarantined} in Quarantäne` : ""}`, tone: s.agents.pending ? "warn" : "", href: "#/rmm/agenten" })}
        ${kpiTileHtml({ label: "Wartungsfenster aktiv", value: String(s.maintenanceActive), sub: s.maintenanceActive ? "Alarme ruhen dort" : "keins", href: "#/rmm/wartung" })}
      </div>
    </section>
    <div class="dash-grid mt-4">
      ${card("Richtlinien", [
        row("richtlinien", "Richtlinien", "#/rmm/richtlinien", `Fernwartung <strong>${escapeHtml(rmmAdminLevelText(p.level))}</strong>, Windows Update ${escapeHtml(({ off: "nicht verwaltet", scan: "nur erkennen", approve: "nach Freigabe", auto: "automatisch" })[p.patchMode] || String(p.patchMode))}; eigene Ebenen: ${plural(p.roles, "Rolle", "Rollen")}, ${plural(p.customers, "Kunde", "Kunden")}, ${plural(p.locations, "Standort", "Standorte")}, ${plural(p.devices, "Gerät", "Geräte")}`),
      ])}
      ${card("Überwachung", [
        row("checks", "Checks und Vorlagen", "#/rmm/checks", `${own(s.checks, "aktiv")}; ${plural(s.checks.templates, "Vorlage", "Vorlagen")} im Einsatz`),
        row("benachrichtigungen", "Benachrichtigungen", "#/rmm/benachrichtigungen", s.notifications.global + s.notifications.customers ? own(s.notifications, "Regeln aktiv") : `<span class="status-warn"><span aria-hidden="true">!</span> keine Regel — Alarme gehen an niemanden</span>`),
        row("wartung", "Wartungsfenster", "#/rmm/wartung", s.maintenanceActive ? `${s.maintenanceActive} aktiv` : "keins aktiv"),
        row("gruppen", "Gerätegruppen", "#/rmm/gruppen", own(s.groups)),
      ])}
      ${card("Software und Updates", [
        row("software", "Softwarekatalog", "#/rmm/software", own(s.software, "Pakete")),
        row("updates", "Windows Update", "#/rmm/updates", `${s.stops.some((x) => x.flag === "patch_rollout") ? `<span class="status-fail"><span aria-hidden="true">✕</span> Notbremse gezogen</span>` : "Ausrollung läuft"}${s.patchHolds ? `; ${plural(s.patchHolds, "Update", "Updates")} zurückgehalten` : ""}`),
      ])}
      ${card("Automatisierung", [
        row("skripte", "Skripte und Bibliothek", "#/rmm/skripte", own(s.scripts, "Skripte")),
        row("jobs", "Jobs", "#/rmm/jobs", `${s.jobs.enabled} aktiv, ${s.jobs.scheduled} mit Zeitplan${s.jobs.paused ? `, <span class="status-warn"><span aria-hidden="true">!</span> ${s.jobs.paused} angehalten</span>` : ""}${s.jobs.nextRunAt ? `; nächster Lauf ${escapeHtml(new Date(s.jobs.nextRunAt).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }))}` : ""}`),
      ])}
      ${card("Agent", [
        row("agenten", "Lebenszyklus und Freigaben", "#/rmm/agenten", `${s.agents.active} aktiv${s.agents.pending ? `, <strong>${s.agents.pending} warten auf Freigabe</strong>` : ""}`),
        row("agent-versionen", "Agent-Versionen", "#/rmm/agent-versionen", s.agentVersions ? `empfohlen ${escapeHtml(s.agentVersions.recommended || s.agentVersions.current || "–")}, mindestens ${escapeHtml(s.agentVersions.minimum || "–")}` : "noch nichts festgelegt"),
        row("flags", "Feature Flags und Notaus", "#/rmm/flags", s.stops.length ? `<span class="status-fail"><span aria-hidden="true">✕</span> ${escapeHtml(rmmAdminStopsText(s.stops))}</span>` : "kein Notaus"),
      ])}
    </div>`;
}

// --- Kunde (#/rmm/verwaltung/kunde/:id) ------------------------------------------------------------

async function renderRmmAdminCustomer(customerId) {
  view.innerHTML = loadingHtml("Lädt Einstellungen des Kunden …");
  const [data, cust, s] = await Promise.all([
    api(`/api/rmm/policies?customerId=${encodeURIComponent(customerId)}`),
    api(`/api/customers/${encodeURIComponent(customerId)}`),
    api(`/api/rmm/admin/summary?customerId=${encodeURIComponent(customerId)}`),
  ]);
  const customer = cust.customer;
  const cid = customer.id;
  rmmAdminCustomer = { id: cid, name: customer.name };
  setHeaderPath(["RMM", "#/rmm"], ["Verwaltung", "#/rmm/verwaltung"], customer.name);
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

  // Herkunft auf Kundenebene. Rollen liegen darüber (Global → Rolle → Kunde): sie gelten nur, wo
  // der Kunde nichts Eigenes setzt — dann steht die Abweichung je Rolle dabei.
  const originHtml = (k) => {
    // Die Stufe setzt eine Ebene, wenn sie remoteLevel ODER einen der Einzelschalter trägt.
    const sets = (layer) => k === "remoteLevel"
      ? has(layer, "remoteLevel") || Object.keys(layer || {}).some((x) => settings[x]?.level)
      : has(policyExpand(settings, layer), k);
    const valueIn = (layer) => k === "remoteLevel"
      ? (has(layer, "remoteLevel") ? rmmAdminLevelText(layer.remoteLevel) : "Individuell")
      : policyValueText(settings[k], policyExpand(settings, layer)[k]);
    if (sets(custOwn)) return rmmStatusBadge("info", "eigener Wert");
    const base = globalRow && sets(globalRow.settings) ? "geerbt: Global" : "Standard";
    const byRole = roleRows.filter((r) => sets(r.settings)).map((r) => `${roles[r.role] || r.role}: ${valueIn(r.settings)}`);
    return `${escapeHtml(base)}${byRole.length ? `<div class="text-xs muted">${escapeHtml(byRole.join(" · "))}</div>` : ""}`;
  };
  const summary = (obj) => {
    const entries = Object.entries(obj || {});
    if (!entries.length) return `<span class="muted">nichts Eigenes</span>`;
    return entries.map(([k, v]) => `${escapeHtml(settings[k]?.label || k)}: <strong>${escapeHtml(policyValueText(settings[k], v))}</strong>`).join(" · ");
  };
  const visible = (k) => policyShown(settings[k], (key) => forCustomer[key]);
  const policyRowsHtml = (keys) => keys.filter(visible).map((k) => {
    const help = k === "remoteLevel" ? (settings[k].valueHelp || {})[forCustomer[k]] : settings[k].help;
    return `<tr>
      <th scope="row" data-label="Einstellung">${escapeHtml(settings[k].label)}${help ? `<div class="text-xs fw-normal muted">${escapeHtml(help)}</div>` : ""}</th>
      <td data-label="Wert"><strong>${escapeHtml(policyValueText(settings[k], forCustomer[k]))}</strong></td>
      <td data-label="Herkunft">${originHtml(k)}</td></tr>`;
  }).join("");
  const policyTable = (groups) => groups.map((g) => `
    <h3 class="mt-4">${escapeHtml(g.name)}</h3>
    <table class="data-table is-compact is-cards">
      <caption class="sr-only">${escapeHtml(g.name)}</caption>
      <thead><tr><th scope="col">Einstellung</th><th scope="col">Wert</th><th scope="col">Herkunft</th></tr></thead>
      <tbody>${policyRowsHtml(g.keys)}</tbody>
    </table>`).join("");
  const ownCount = Object.keys(custOwn).length;
  const brake = s.stops.find((x) => x.flag === "patch_rollout");
  const ownText = (o, word) => (o.own ? `${o.own} ${word}` : `keine eigenen ${word}`);

  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/verwaltung">Verwaltung</a></div>
        <h1>${escapeHtml(customer.name)}</h1>
        <p class="measure muted">Was für die Geräte dieses Kunden gilt und wo er vom Standard abweicht. Reihenfolge der Richtlinien: Global → Geräterolle → Kunde → Standort → Gerät; die spezifischste gewinnt.</p></div>
      <div class="view-header-actions">
        <a class="btn btn-ghost" href="#/kunden/${cid}">Zum Kunden</a>
        ${mayEdit ? `<button type="button" class="btn btn-primary" data-edit-customer>Richtlinie bearbeiten …</button>` : ""}
      </div>
    </div>
    <section class="card">
      <h2 class="mt-0">Zustand</h2>
      <div class="kpi-grid">
        ${kpiTileHtml({ label: "Fernwartung", value: rmmAdminLevelText(s.policy.level), sub: ownCount ? `${ownCount} eigene ${ownCount === 1 ? "Einstellung" : "Einstellungen"}` : "wie die Vorgabe", href: `#/rmm/verwaltung/kunde/${cid}` })}
        ${kpiTileHtml({ label: "Agenten", value: String(s.agents.active), sub: s.agents.pending ? `${s.agents.pending} warten auf Freigabe` : "keiner wartet", tone: s.agents.pending ? "warn" : "", href: `#/rmm/verwaltung/kunde/${cid}/agenten` })}
        ${kpiTileHtml({ label: "Installationspakete", value: String(s.profiles.active), sub: s.profiles.active ? "gültig" : "keins gültig — für neue Geräte eins anlegen", tone: s.profiles.active ? "" : "warn", href: `#/rmm/verwaltung/kunde/${cid}/agenten` })}
        ${kpiTileHtml({ label: s.stops.length ? "Angehalten" : "Befehle und Updates", value: s.stops.length ? String(s.stops.length) : "laufen", sub: s.stops.length ? rmmAdminStopsText(s.stops) : "kein Notaus, keine Notbremse", tone: s.stops.length ? "danger" : "ok", href: rmmAdminStopHref(s.stops) })}
      </div>
    </section>
    <section class="card mt-4">
      <h2 class="mt-0">Richtlinie des Kunden</h2>
      <p class="m-0 muted">${ownCount ? `${ownCount} ${ownCount === 1 ? "Einstellung weicht" : "Einstellungen weichen"} für diesen Kunden ab.` : "Dieser Kunde übernimmt alles von Global und den Geräterollen."}</p>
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
            <td data-label="Weicht ab" class="text-sm">${summary(r && r.settings)}</td>
            ${mayEdit ? `<td data-label="Aktionen"><button type="button" class="btn btn-ghost btn-sm" data-edit-location="${l.id}">Bearbeiten …</button></td>` : ""}</tr>`;
        }).join("")}</tbody></table>` : `<div class="empty-state"><p>Für diesen Kunden sind keine Standorte angelegt.</p></div>`}
    </section>
    <section class="card mt-4">
      <h2 class="mt-0">Geräte mit eigener Richtlinie</h2>
      ${devRows.length ? `<table class="data-table is-cards">
        <caption class="sr-only">Geräte mit eigener Richtlinie</caption>
        <thead><tr><th scope="col">Gerät</th><th scope="col">Weicht ab</th></tr></thead>
        <tbody>${devRows.map((p) => `<tr>
          <th scope="row" data-label="Gerät"><a class="row-link" href="#/kunden/${cid}/geraete/${p.general_device_id}?tab=richtlinie">${escapeHtml(p.device_name || `Gerät #${p.general_device_id}`)}</a></th>
          <td data-label="Weicht ab" class="text-sm">${summary(p.settings)}</td></tr>`).join("")}</tbody></table>`
        : `<p class="muted m-0">Kein Gerät hat eine eigene Richtlinie. Das legt man in der Geräteansicht im Reiter Richtlinie fest.</p>`}
    </section>
    <section class="card mt-4">
      <h2 class="mt-0">Nur für diesen Kunden</h2>
      <dl class="facts">
        <div><dt><a href="#/rmm/verwaltung/kunde/${cid}/agenten">Agenten und Installation</a></dt>
          <dd>${s.profiles.active} von ${s.profiles.total} Installationspaketen gültig; Bedenkzeit für riskante Aktionen ${s.bedenkzeit ? "<strong>an</strong>" : "aus"}</dd></div>
        ${can("rmm.checks.edit") ? `<div><dt><a href="#/rmm/checks">Checks</a></dt><dd>${ownText(s.checks, "Checks")} (dazu ${s.checks.global} globale)</dd></div>` : ""}
        ${can("rmm.notifications.edit") ? `<div><dt><a href="#/rmm/benachrichtigungen">Benachrichtigungen</a></dt><dd>${ownText(s.notifications, "Regeln")} (dazu ${s.notifications.global} globale)</dd></div>` : ""}
        ${can("rmm.software.read") ? `<div><dt><a href="#/rmm/software">Softwarekatalog</a></dt><dd>${ownText(s.software, "Pakete")}</dd></div>` : ""}
        ${can("rmm.script.run") || can("rmm.scripts.edit") ? `<div><dt><a href="#/rmm/skripte">Skripte</a></dt><dd>${ownText(s.scripts, "Skripte")}</dd></div>` : ""}
        ${can("rmm.checks.edit") ? `<div><dt><a href="#/rmm/gruppen">Gerätegruppen</a></dt><dd>${ownText(s.groups, "Gruppen")}</dd></div>` : ""}
        <div><dt><a href="#/rmm/wartung">Wartungsfenster</a></dt><dd>${s.maintenanceActive ? `${s.maintenanceActive} aktiv` : "keins aktiv"}</dd></div>
        ${can("rmm.patch.approve") ? `<div><dt><a href="#/rmm/updates">Windows Update</a></dt><dd>${brake ? `<span class="status-fail"><span aria-hidden="true">✕</span> Notbremse gezogen</span>` : "Ausrollung läuft"}; Modus ${escapeHtml(policyValueText(settings.patchMode, forCustomer.patchMode))}</dd></div>` : ""}
        <div><dt><a href="#/kunden/${cid}/bericht">Compliance-Bericht</a></dt><dd>Stand der Geräte gegen Pflichtsoftware und Sicherheit</dd></div>
      </dl>
    </section>`;

  view.querySelector("[data-edit-customer]")?.addEventListener("click", async () => {
    const saved = await rmmEditPolicyLayer({
      title: `Richtlinie für ${customer.name}`, scope: "customer", ref: { customerId: cid },
      current: custOwn, inheritedValues: withGlobal, settings,
    });
    if (saved) renderRmmAdminCustomer(cid);
  });
  view.querySelectorAll("[data-edit-location]").forEach((btn) => btn.addEventListener("click", async () => {
    const l = locations.find((x) => String(x.id) === btn.dataset.editLocation);
    const r = locRows.find((p) => p.location_id === l.id);
    const saved = await rmmEditPolicyLayer({
      title: `Richtlinie für Standort ${l.name}`, scope: "location", ref: { locationId: l.id },
      current: r ? r.settings || {} : {}, inheritedValues: forCustomer, settings,
    });
    if (saved) renderRmmAdminCustomer(cid);
  }));
}
