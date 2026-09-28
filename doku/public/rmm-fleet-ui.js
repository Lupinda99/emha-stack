// rmm-fleet-ui.js — RMM-Reiter und Geräte-Lagebild (Auftrag 2026-09-28).
//
// „Auf einen Blick sehen, wie, wo und was geht — pro Gerät": #/rmm/geraete listet jedes Gerät mit
// Agent als eine Zeile, das Dringendste oben (lib/rmm-fleet.js bewertet). Zustand immer als Wort
// mit Zeichen, Befunde als kurze Sätze, Auslastung als Zahl mit Balken. Die Zeile öffnet die
// Geräteansicht (Liste links, Daten und Werkzeuge rechts).
//
// Dazu die Reiterleiste über allen RMM-Seiten, damit Softwarekatalog, Updates, Skripte usw. nicht
// mehr nur im Mehr-Menü der Startseite stehen.

function rmmTabsHtml(active) {
  const tabs = [
    { key: "uebersicht", label: "Übersicht", href: "#/rmm" },
    { key: "geraete", label: "Geräte", href: "#/rmm/geraete" },
    { key: "alarme", label: "Alarme", href: "#/rmm/alarme" },
    can("rmm.software.read") ? { key: "software", label: "Software", href: "#/rmm/software" } : null,
    can("rmm.patch.approve") ? { key: "updates", label: "Windows Update", href: "#/rmm/updates" } : null,
    can("rmm.script.run") || can("rmm.scripts.edit") ? { key: "skripte", label: "Skripte", href: "#/rmm/skripte" } : null,
    can("rmm.jobs.edit") ? { key: "jobs", label: "Jobs", href: "#/rmm/jobs" } : null,
    can("rmm.policies.edit") ? { key: "richtlinien", label: "Richtlinien", href: "#/rmm/richtlinien" } : null,
    can("rmm.checks.edit") ? { key: "checks", label: "Checks", href: "#/rmm/checks" } : null,
  ].filter(Boolean);
  return `<nav class="tabs rmm-tabs" aria-label="RMM-Bereiche">${tabs
    .map((t) => `<a class="tab-btn${t.key === active ? " active" : ""}" href="${t.href}"${t.key === active ? ' aria-current="page"' : ""}>${escapeHtml(t.label)}</a>`)
    .join("")}</nav>`;
}

// Setzt die Reiterleiste unter den Kopf jeder RMM-Seite. route() meldet den aktiven Reiter; ein
// Beobachter setzt die Leiste auch nach einem Neuzeichnen der Seite (Alarm bestätigt, Filter
// geändert) wieder ein — so braucht keine der rund fünfzehn Ansichten eine eigene Änderung.
let rmmTabsActive = null;
let rmmTabsObserver = null;
function ensureRmmTabs() {
  if (rmmTabsActive === null || !window.location.hash.startsWith("#/rmm")) return;
  const head = view.querySelector(":scope > .view-header");
  if (head && !view.querySelector(".rmm-tabs")) head.insertAdjacentHTML("afterend", rmmTabsHtml(rmmTabsActive));
}
function withRmmTabs(active, rendering) {
  rmmTabsActive = active;
  if (!rmmTabsObserver) {
    rmmTabsObserver = new MutationObserver(ensureRmmTabs);
    rmmTabsObserver.observe(view, { childList: true });
  }
  return Promise.resolve(rendering).then((result) => { ensureRmmTabs(); return result; });
}

const FLEET_STATE = {
  offline: { word: "Offline", sign: "✕", badge: "badge-danger" },
  critical: { word: "Kritisch", sign: "!", badge: "badge-danger" },
  warning: { word: "Warnung", sign: "!", badge: "badge-warn" },
  ok: { word: "In Ordnung", sign: "✓", badge: "badge-ok" },
};

function fleetStateHtml(i) {
  const s = FLEET_STATE[i.state] || FLEET_STATE.ok;
  return `<span class="badge ${s.badge}">${s.sign} ${s.word}</span>${i.inMaintenance ? ` <span class="badge badge-info">‖ Wartung</span>` : ""}`;
}

function fleetMeterHtml(label, pct, warnAt, failAt, title) {
  if (pct === null || pct === undefined) return "";
  const tone = pct >= failAt ? "is-fail" : pct >= warnAt ? "is-warn" : "";
  return `<div class="fleet-meter" title="${escapeHtml(title || `${label} ${pct} %`)}">
    <span class="fleet-meter-label">${escapeHtml(label)}</span><span class="fleet-meter-num">${pct} %</span>
    <div class="health-bar fleet-bar ${tone}"><span style="--pct: ${Math.max(0, Math.min(100, pct))}%"></span></div>
  </div>`;
}

function fleetSecurityHtml(i) {
  const mark = (label, ok) => {
    const state = ok === null || ok === undefined ? "unknown" : ok ? "ok" : "bad";
    const sign = state === "ok" ? "✓" : state === "bad" ? "✕" : "–";
    const word = state === "ok" ? "an" : state === "bad" ? "aus" : "unbekannt";
    return `<span class="fleet-sec is-${state}" title="${escapeHtml(`${label}: ${word}`)}">${sign} ${escapeHtml(label)}</span>`;
  };
  return `<div class="fleet-secs">${mark("Virenschutz", i.defender)}${mark("Firewall", i.firewall)}${mark("BitLocker", i.bitlocker)}</div>`;
}

function fleetContactText(i) {
  if (!i.lastSeenAt) return "nie";
  return i.online ? "online" : relativeTimeDe(Date.now() - new Date(i.lastSeenAt).getTime());
}

function fleetRowHtml(i, { showCustomer = true } = {}) {
  const href = `#/kunden/${i.customerId}/geraete/${i.id}`;
  const where = [showCustomer ? i.customerName : "", i.location].filter(Boolean).join(" · ");
  return `<tr data-row-menu="">
    <td data-label="Zustand">${fleetStateHtml(i)}</td>
    <td data-label="Gerät"><a class="row-link" href="${href}">${escapeHtml(i.name)}</a>
      <div class="text-xs muted">${escapeHtml([i.kind, i.os].filter(Boolean).join(" · ") || "—")}</div></td>
    <td data-label="Wo">${escapeHtml(where || "—")}</td>
    <td data-label="Was ist los">${i.issues.length
      ? `<ul class="fleet-issues">${i.issues.map((x) => `<li class="is-${x.level}">${escapeHtml(x.text)}</li>`).join("")}</ul>`
      : `<span class="muted">nichts</span>`}</td>
    <td data-label="Auslastung" class="col-desk">${i.state === "offline" ? `<span class="muted">—</span>` : `
      ${fleetMeterHtml("CPU", i.cpu, 80, 92)}
      ${fleetMeterHtml("RAM", i.mem, 85, 95)}
      ${i.disk ? fleetMeterHtml(i.disk.drive || "Platte", i.disk.percent, 85, 92, `Laufwerk ${i.disk.drive}: ${i.disk.percent} % belegt, ${i.disk.freeGb} GB frei`) : ""}`}</td>
    <td data-label="Sicherheit" class="col-desk">${fleetSecurityHtml(i)}</td>
    <td data-label="Kontakt">${escapeHtml(fleetContactText(i))}<div class="text-xs muted">${escapeHtml(i.agentVersion ? `Agent ${i.agentVersion}` : "")}</div></td>
  </tr>`;
}

function fleetTableHtml(items, opts) {
  return `<div class="table-wrap"><table class="data-table fleet-table">
    <thead><tr><th>Zustand</th><th>Gerät</th><th>Wo</th><th>Was ist los</th><th class="col-desk">Auslastung</th><th class="col-desk">Sicherheit</th><th>Kontakt</th></tr></thead>
    <tbody>${items.map((i) => fleetRowHtml(i, opts)).join("")}</tbody></table></div>`;
}

const FLEET_FILTERS = [
  { key: "problems", label: "Mit Befund" },
  { key: "offline", label: "Offline" },
  { key: "critical", label: "Kritisch" },
  { key: "warning", label: "Warnung" },
  { key: "ok", label: "In Ordnung" },
  { key: "", label: "Alle" },
];

async function renderRmmFleet(query) {
  view.innerHTML = loadingHtml("Lädt Geräte...");
  setHeaderPath(["RMM", "#/rmm"], "Geräte");
  const state = query.has("zustand") ? query.get("zustand") : "problems";
  const customer = query.get("kunde") || "";
  const q = query.get("q") || "";
  const page = Number(query.get("seite")) || 1;
  const params = new URLSearchParams({ state, page: String(page), pageSize: "100" });
  if (customer) params.set("customer", customer);
  if (q) params.set("q", q);
  const [data, { customers }] = await Promise.all([api(`/api/rmm/fleet?${params}`), api("/api/customers")]);

  const hashFor = (over) => {
    const p = new URLSearchParams();
    const s = over.zustand !== undefined ? over.zustand : state;
    if (s !== "problems") p.set("zustand", s);
    const k = over.kunde !== undefined ? over.kunde : customer;
    if (k) p.set("kunde", k);
    const qq = over.q !== undefined ? over.q : q;
    if (qq) p.set("q", qq);
    if (over.seite && over.seite > 1) p.set("seite", String(over.seite));
    const s2 = p.toString();
    return `#/rmm/geraete${s2 ? `?${s2}` : ""}`;
  };
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Geräte</h1>
        <p class="measure muted">Jedes Gerät mit Agent in einer Zeile: Zustand, Ort und was gerade nicht stimmt — das Dringendste oben. Ein Klick öffnet das Gerät mit allen Daten und Werkzeugen.</p></div>
      ${customer ? `<div class="cluster"><a class="btn btn-ghost" href="#/kunden/${encodeURIComponent(customer)}">Zum Kunden</a>
        <a class="btn btn-secondary" href="#/kunden/${encodeURIComponent(customer)}/agenten">Agenten und Installation</a></div>` : ""}
    </div>
    <nav class="tabs" aria-label="Nach Zustand filtern">${FLEET_FILTERS.map((f) => {
      const n = f.key === "" ? data.counts.all : data.counts[f.key];
      const on = f.key === state;
      return `<a class="tab-btn${on ? " active" : ""}" href="${hashFor({ zustand: f.key, seite: 1 })}"${on ? ' aria-current="page"' : ""}>${escapeHtml(f.label)} (${n})</a>`;
    }).join("")}</nav>
    <form class="toolbar" id="fleet-filter" role="search">
      <input type="search" id="fleet-q" placeholder="Gerät, Kunde, Standort, Betriebssystem" aria-label="Suchen" value="${escapeHtml(q)}">
      <select id="fleet-customer" aria-label="Kunde"><option value="">Alle Kunden</option>${customers
        .filter((c) => c.active !== false)
        .map((c) => `<option value="${c.id}"${String(c.id) === customer ? " selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select>
      <button type="submit" class="btn btn-secondary">Filtern</button>
    </form>
    <section class="dash-card">
      ${data.items.length ? fleetTableHtml(data.items, { showCustomer: !customer })
        : `<div class="empty-state"><p>${state === "problems" && !q ? "Kein Gerät mit Befund — alles in Ordnung." : "Kein Gerät passt zu diesem Filter."}</p></div>`}
      ${pages > 1 ? `<p class="doku-subsection-foot">Seite ${data.page} von ${pages}
        ${data.page > 1 ? ` · <a href="${hashFor({ seite: data.page - 1 })}">zurück</a>` : ""}
        ${data.page < pages ? ` · <a href="${hashFor({ seite: data.page + 1 })}">weiter</a>` : ""}</p>` : ""}
    </section>`;

  document.getElementById("fleet-filter").addEventListener("submit", (e) => {
    e.preventDefault();
    window.location.hash = hashFor({ q: document.getElementById("fleet-q").value.trim(), kunde: document.getElementById("fleet-customer").value, seite: 1 }).slice(1);
  });
}

// Kachel auf der RMM-Übersicht: die dringendsten Geräte, damit man von dort nicht erst suchen muss.
async function mountFleetProblems(container) {
  if (!container) return;
  let data;
  try {
    data = await api("/api/rmm/fleet?state=problems&pageSize=8");
  } catch {
    container.innerHTML = "";
    return;
  }
  container.innerHTML = `
    <section class="dash-card">
      <header class="dash-card-head"><h2>Geräte mit Befund</h2><span class="muted">${data.counts.problems > data.items.length ? `die ${data.items.length} dringendsten von ${data.counts.problems}` : `${data.counts.problems} von ${data.counts.all} Geräten`}</span></header>
      ${data.items.length ? fleetTableHtml(data.items) : `<p class="muted dash-card-empty">Alle ${data.counts.all} Geräte in Ordnung.</p>`}
      <p class="doku-subsection-foot"><a href="#/rmm/geraete">Alle Geräte im Lagebild</a> · <a href="#/rmm/geraete?zustand=offline">nur offline</a></p>
    </section>`;
}
