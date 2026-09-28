// rmm-fleet-ui.js — RMM-Reiter und Geräte-Lagebild (Auftrag 2026-09-28).
//
// „Auf einen Blick sehen, wie, wo und was geht — pro Gerät": das Lagebild „alle Geräte"
// (#/rmm?ansicht=geraete) listet jedes Gerät mit Agent als eine Zeile, das Dringendste oben
// (lib/rmm-fleet.js bewertet), dazu alle dokumentierten Geräte mit und ohne Agent (Liste
// der früheren Seite „Alle Geräte" — Darstellung „Inventar", device-file-ui.js). Zustand als Wort mit Zeichen,
// Befunde als kurze Sätze, Auslastung als Zahl mit Balken. Die Zeile öffnet das Gerät beim Kunden.
//
// Dazu die Reiterleiste über allen RMM-Seiten (Navigations-Umbau Welle 2): Lagebild | Alarme |
// Konfiguration. RMM oben ist nur noch kundenübergreifend; alles je Kunde liegt beim Kunden.

function rmmTabsHtml(active) {
  const tabs = [
    { key: "lagebild", label: "Lagebild", href: "#/rmm" },
    { key: "alarme", label: "Alarme", href: "#/rmm/alarme" },
    // Alles Einstellbare (rmm-admin-ui.js, Seitenleiste).
    can("rmm.view") && { key: "konfiguration", label: "Konfiguration", href: "#/rmm/konfiguration" },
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
  // Seitenleiste der Konfiguration (rmm-admin-ui.js) nur, wenn withRmmAdmin sie gleich wieder setzt.
  if (typeof rmmAdminActive !== "undefined") rmmAdminActive = null;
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

// Lagebild „Alle Geräte" hat zwei Darstellungen derselben Auswahl (Navigations-Umbau Welle 2):
//   Zustand   — Geräte mit Agent, das Dringendste oben, mit Befunden/Auslastung/Sicherheit
//               (vorher #/rmm/geraete)
//   Inventar  — jedes dokumentierte Gerät mit UND ohne Agent, Filter und Sammelaktionen
//               (vorher #/geraete-alle, device-file-ui.js renderAllDevicesList)
function rmmGeraeteModeHtml(mode) {
  const items = [["zustand", "Zustand (mit Agent)", "#/rmm?ansicht=geraete"], ["inventar", "Inventar und Sammelaktionen (mit und ohne Agent)", "#/rmm?ansicht=geraete&liste=inventar"]];
  return `<div class="segmented mb-3" role="group" aria-label="Darstellung" data-geraete-mode>${items.map(([k, label, href]) =>
    `<a class="seg-btn${k === mode ? " is-active" : ""}" href="${href}"${k === mode ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</div>`;
}

// Lagebild „Alle Geräte · Zustand" (#/rmm?ansicht=geraete): in den Behälter des Lagebilds
// (renderRmmOverview), ohne eigenen Kopf. Filter stehen in der Adresse (zustand, kunde, q, seite).
async function renderRmmFleet(query, container) {
  const state = query.has("zustand") ? query.get("zustand") : "problems";
  const customer = query.get("kunde") || "";
  const q = query.get("q") || "";
  const page = Number(query.get("seite")) || 1;
  const params = new URLSearchParams({ state, page: String(page), pageSize: "100" });
  if (customer) params.set("customer", customer);
  if (q) params.set("q", q);
  const [data, { customers }] = await Promise.all([api(`/api/rmm/fleet?${params}`), api("/api/customers")]);

  const hashFor = (over) => {
    const p = new URLSearchParams({ ansicht: "geraete" });
    const s = over.zustand !== undefined ? over.zustand : state;
    if (s !== "problems") p.set("zustand", s);
    const k = over.kunde !== undefined ? over.kunde : customer;
    if (k) p.set("kunde", k);
    const qq = over.q !== undefined ? over.q : q;
    if (qq) p.set("q", qq);
    if (over.seite && over.seite > 1) p.set("seite", String(over.seite));
    return `#/rmm?${p}`;
  };
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  container.innerHTML = `
    ${rmmGeraeteModeHtml("zustand")}
    <div class="segmented mb-3" role="group" aria-label="Nach Zustand filtern">${FLEET_FILTERS.map((f) => {
      const n = f.key === "" ? data.counts.all : data.counts[f.key];
      const on = f.key === state;
      return `<a class="seg-btn${on ? " is-active" : ""}" href="${hashFor({ zustand: f.key, seite: 1 })}"${on ? ' aria-current="page"' : ""}>${escapeHtml(f.label)} <span class="chip-count">${n}</span></a>`;
    }).join("")}</div>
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

  container.querySelector("#fleet-filter").addEventListener("submit", (e) => {
    e.preventDefault();
    window.location.hash = hashFor({ q: container.querySelector("#fleet-q").value.trim(), kunde: container.querySelector("#fleet-customer").value, seite: 1 }).slice(1);
  });
}
