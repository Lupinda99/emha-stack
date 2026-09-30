// rmm-dashboard-ui.js — RMM › Dashboard: Überblick (#/rmm) und Kunden (#/rmm/kunden)
// (Ninja-Umbau Welle 2, Paket C, 2026-09-30).
//
// Überblick, drei Spalten (`.work-body.is-fit`, `.work-cols.cols-3`): links die Kundenliste (schlimmste
// zuerst, Suche, Zähler ✕ ! ○ als Links auf die gefilterte Geräteliste), in der Mitte Geräte-Betriebszustand
// und Gerätegesundheit (jede Zahl ein Link), rechts Ausgeführte Aktionen, Bedenkzeit-Warteschlange (mit
// Abbrechen) und Neu gemeldet (Freigeben). Kunden: die bisherige Tabelle „Nach Kunden" mit allen Spalten
// und dem Compliance-Link. Geräte (#/rmm/geraete) ist die globale Gerätetabelle (device-table-ui.js).
//
// Kopf und Reiter setzt withRmmTabs (rmm-fleet-ui.js); die Karten und ihre Ziele kommen von dort und aus
// public/rmm-health-map.js. Geladen NACH app.js und den rmm-*-ui.js.

// --- Überblick -------------------------------------------------------------------------------------

function rmmCustomerListRowHtml(c) {
  const devices = `${c.devices} ${c.devices === 1 ? "Gerät" : "Geräte"}`;
  const sub = `${devices} · ${c.agentDevices} mit Agent · ${c.agents.online} online`;
  return `<li data-name="${escapeHtml(String(c.name).toLowerCase())}"><div class="stripe-row ${rmmCustomerStripe(c)}">
    <span class="stripe-row-icon">${rmmIcon("building", 16)}</span>
    <span class="stripe-row-main"><a class="row-link stripe-row-name" href="#/kunden/${c.id}">${escapeHtml(c.name)}</a><span class="stripe-row-sub">${escapeHtml(sub)}</span></span>
    <span class="stripe-row-counts">${rmmCountLinksHtml(c)}</span>
  </div></li>`;
}

function rmmCustomerListCardHtml(sum) {
  const list = sum.customers || [];
  return `<section class="card is-fill">
    <div class="card-head"><h2>Kunden</h2><span class="card-meta" id="rmm-cust-count" role="status">${list.length} ${list.length === 1 ? "Ergebnis" : "Ergebnisse"}</span></div>
    <div class="card-tools"><label class="sr-only" for="rmm-cust-q">Nach Kunden suchen</label><input id="rmm-cust-q" type="search" placeholder="Nach Kunden suchen" autocomplete="off"></div>
    <div class="card-scroll">${list.length
      ? `<ul class="stripe-list" id="rmm-cust-list">${list.map(rmmCustomerListRowHtml).join("")}</ul><p class="muted text-sm m-0" id="rmm-cust-none" hidden>Kein Kunde passt zur Suche.</p>`
      : `<div class="empty-state"><p>Noch kein Kunde mit Agent.</p></div>`}</div>
  </section>`;
}

function rmmWireCustomerSearch() {
  const input = document.getElementById("rmm-cust-q");
  const list = document.getElementById("rmm-cust-list");
  if (!input || !list) return;
  const count = document.getElementById("rmm-cust-count");
  const none = document.getElementById("rmm-cust-none");
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    let n = 0;
    for (const li of list.children) {
      const hit = !q || li.dataset.name.includes(q);
      li.hidden = !hit;
      if (hit) n += 1;
    }
    if (count) count.textContent = `${n} ${n === 1 ? "Ergebnis" : "Ergebnisse"}`;
    if (none) none.hidden = n > 0;
  });
}

// Bedenkzeit-Warteschlange: nur, wenn etwas wartet (oder ein Glocken-Link ?bedenkzeit=<id> auf einen Antrag zeigt).
function rmmHoldsCardHtml(holds) {
  if (!holds) return "";
  const focusId = typeof holdFocusId === "function" ? holdFocusId() : null;
  if (!holds.items.length) {
    return focusId
      ? `<section class="card"><div class="card-head"><h2>Bedenkzeit</h2></div><p class="m-0 muted">Dieser Antrag wartet nicht mehr — er ist schon ausgeführt oder abgebrochen. Der Verlauf steht im Änderungsverlauf.</p></section>`
      : "";
  }
  const rows = holds.items.map((h) => `<li class="rel-item gap-3 flex-wrap" data-hold-row="${h.id}"${String(h.id) === String(focusId) ? ' aria-current="true"' : ""}>
    <div>
      <strong>${escapeHtml(h.summary)}</strong>
      <div class="text-xs muted">${h.customer_id ? `<a href="#/kunden/${h.customer_id}/rmm?abschnitt=bedenkzeit">${escapeHtml(h.customer_name || "")}</a> · ` : ""}${escapeHtml(h.risk_label || h.risk_class || "")} · ${escapeHtml(h.requested_by)}, ${window.stackFormat.dateTime(h.requested_at)}</div>
      <div class="text-xs">${holdBadgeHtml(h.hold_until)}${h.notify_error ? ` <span class="badge badge-danger" title="${escapeHtml(h.notify_error)}">! Nachricht nicht zugestellt</span>` : ""}</div>
    </div>
    ${h.can_cancel ? `<button type="button" class="ml-auto btn btn-secondary btn-sm hold-cancel-btn" data-id="${h.id}" data-summary="${escapeHtml(h.summary)}">Abbrechen</button>` : ""}
  </li>`).join("");
  return `<section class="card" id="rmm-holds"><div class="card-head"><h2>Bedenkzeit</h2><span class="card-meta">${holds.items.length} ${holds.items.length === 1 ? "Aktion wartet" : "Aktionen warten"}</span></div>
    <p class="mt-0 mb-2 text-xs muted">Riskante Aktionen laufen erst nach ${holds.holdMinutes} Minuten. Bis dahin kann jeder mit dem passenden Recht sie abbrechen.</p>
    <ul class="rel-list">${rows}</ul></section>`;
}

// Neu gemeldet: Agenten, die auf Freigabe warten.
const RMM_NEW_MAX = 6;
function rmmNewAgentsCardHtml(pending) {
  if (!pending) return "";
  const items = pending.items || [];
  const mayApprove = can("rmm.agent.quarantine");
  const head = `<div class="card-head"><h2>Neu gemeldet</h2>${items.length ? `<span class="card-meta">${items.length} ${items.length === 1 ? "wartet" : "warten"} auf Freigabe</span>` : ""}</div>`;
  if (!items.length) return `<section class="card">${head}<p class="m-0 muted"><span aria-hidden="true">✓</span> Kein Agent wartet auf Freigabe.</p></section>`;
  const rows = items.slice(0, RMM_NEW_MAX).map((a) => {
    const dev = a.general_device_id ? a.general_device_id : `agent-${a.id}`;
    const facts = [a.location_name, a.agent_version ? `Agent ${a.agent_version}` : "", a.approval_pending_at ? relativeTimeDe(Date.now() - new Date(a.approval_pending_at).getTime()) : ""].filter(Boolean);
    return `<li class="rel-item gap-3 flex-wrap">
      <div><span class="badge badge-warn">! Freigabe</span>
        <strong><a href="#/kunden/${a.customer_id}/geraete/${dev}">${escapeHtml(a.hostname || `Agent #${a.id}`)}</a></strong> ·
        <a href="#/kunden/${a.customer_id}">${escapeHtml(a.customer_name)}</a>
        <div class="text-xs muted">${escapeHtml(facts.join(" · "))}</div></div>
      ${mayApprove ? `<button type="button" class="ml-auto btn btn-primary btn-sm" data-approve="${a.id}">Freigeben …</button>` : ""}
    </li>`;
  }).join("");
  const more = items.length > RMM_NEW_MAX ? `<p class="mt-2 mb-0 text-sm"><a href="#/rmm/agenten">und ${items.length - RMM_NEW_MAX} weitere in der Agentenliste</a></p>` : "";
  const note = mayApprove ? "" : `<p class="mt-2 mb-0 text-xs muted">Zum Freigeben fehlt das Recht.</p>`;
  return `<section class="card" id="rmm-new-agents">${head}<ul class="rel-list">${rows}</ul>${more}${note}</section>`;
}

function rmmWireDashboard(root) {
  root.querySelectorAll("[data-rmm-refresh]").forEach((b) => b.addEventListener("click", () => { rmmClearSummary(); route(); }));
  root.querySelectorAll("[data-approve]").forEach((b) => b.addEventListener("click", async () => {
    if (await approveAgents([Number(b.dataset.approve)])) { rmmClearSummary(); route(); }
  }));
  const holds = document.getElementById("rmm-holds");
  if (holds) {
    wireHoldCancel(holds, async () => { rmmClearSummary(); await route(); });
    const focus = holds.querySelector('[aria-current="true"]');
    if (focus) focus.scrollIntoView({ block: "center" });
  }
  rmmWireCustomerSearch();
}

async function renderRmmOverview() {
  if (!can("rmm.view")) {
    view.innerHTML = `<div class="view-header"><div><h1>Dashboard</h1></div></div><div class="empty-state"><p>Für das RMM-Dashboard fehlt das Recht.</p></div>`;
    return;
  }
  const token = dpRouteToken();
  view.innerHTML = loadingHtml("Lädt Dashboard...");
  // Die Auswertung (fleet-summary) und die Übersicht dürfen ausfallen: dann sagt es die Seite auf Deutsch, und die Karten
  // Bedenkzeit (der einzige Ort zum Abbrechen) und Neu gemeldet bleiben nutzbar (Review M5).
  const [sum, o, flagState, actions, pending, holds] = await Promise.all([
    rmmFleetSummary().catch(() => null),
    api("/api/rmm/overview").catch(() => null),
    api("/api/rmm/flags").catch(() => null),
    api("/api/rmm/actions-summary?days=7").catch(() => null),
    api("/api/rmm/agents/pending").catch(() => null),
    api("/api/rmm/holds").catch(() => null),
  ]);
  if (dpRouteMoved(token)) return;
  setHeaderPath("RMM");
  const extra = sum ? { checks: o ? o.checks : undefined, groups: o ? o.groups.length : undefined, customersWith: rmmCustomersWith(sum) } : {};
  view.innerHTML = `
    <div class="view-header"><div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Dashboard</h1>
      <p>${escapeHtml("Alle Kunden auf einen Blick. Jede Zahl führt zur passenden Geräteliste.")}</p></div></div>
    <div class="rmm-banners">${notausBannerHtml(flagState)}${o ? intakeBannerHtml(o.intake) : ""}</div>
    <div class="work-body is-fit">
      <div class="work-cols cols-3">
        <div class="work-col">${sum ? rmmCustomerListCardHtml(sum) : rmmSummaryFailedHtml("Die Kundenliste")}</div>
        <div class="work-col is-scroll">
          ${sum ? rmmBucketCardHtml(sum, { scope: "global" }) + rmmProblemCardHtml(sum, { scope: "global", extra }) : rmmSummaryFailedHtml("Betriebszustand und Gerätegesundheit")}
        </div>
        <div class="work-col is-scroll">
          ${rmmActionsCardHtml(actions, { scope: "global" })}
          ${rmmHoldsCardHtml(holds)}
          ${rmmNewAgentsCardHtml(pending)}
        </div>
      </div>
    </div>`;
  rmmWireDashboard(view);
}

// --- Kunden ----------------------------------------------------------------------------------------

function rmmCustomersFilterHtml(key, unavailable = false) {
  const label = window.dokuRmmHealth.filterLabel(key);
  const text = unavailable ? "kann gerade nicht angewendet werden (die Auswertung ist nicht erreichbar) — alle Kunden" : "Kunden, bei denen es zutrifft";
  return `<div class="hint-bars"><div class="hint-bar${unavailable ? " is-warn" : ""}" role="status"><span class="hint-bar-text"><strong>Filter:</strong> ${escapeHtml(label)} — ${text}</span>
    <a class="btn btn-secondary btn-sm" href="#/rmm/kunden">Filter entfernen</a></div></div>`;
}

// Zeilen als Text für die CSV-Datei (Semikolon, BOM — wie die Gerätetabelle).
function rmmCustomersCsv(rows, head) {
  const cell = window.dokuDeviceTable.csvCell;
  return [head.map(cell).join(";"), ...rows.map((r) => r.map(cell).join(";"))].join("\r\n");
}

async function renderRmmCustomers(query) {
  if (!can("rmm.view")) {
    view.innerHTML = `<div class="view-header"><div><h1>Kunden</h1></div></div><div class="empty-state"><p>Für das RMM fehlt das Recht.</p></div>`;
    return;
  }
  const token = dpRouteToken();
  view.innerHTML = loadingHtml("Lädt Kunden...");
  const H = window.dokuRmmHealth;
  const filterKey = query && H.CUSTOMER_FILTERS.includes(query.get("filter")) ? query.get("filter") : "";
  const [o, sum, swRaw, bkRaw, avRaw, comp] = await Promise.all([
    api("/api/rmm/overview"),
    rmmFleetSummary().catch(() => null),
    // Software-Updates, Datensicherung, Virenschutz: dürfen fehlen, dann ohne Spalte.
    api("/api/rmm/swupdates/summary").catch(() => null),
    api("/api/rmm/backups/summary").catch(() => null),
    api("/api/rmm/av/summary").catch(() => null),
    api("/api/rmm/compliance").catch(() => null),
  ]);
  if (dpRouteMoved(token)) return;
  setHeaderPath(["RMM", "#/rmm"], "Kunden");
  const sw = swRaw || null;
  const bk = bkRaw && bkRaw.jobs ? bkRaw : null;
  const avs = avRaw && avRaw.devices ? avRaw : null;
  const stateOf = new Map(((sum && sum.customers) || []).map((c) => [c.id, c]));
  const swOf = new Map(((sw && sw.customers) || []).map((c) => [c.id, c]));
  const bkOf = new Map(((bk && bk.customers) || []).map((c) => [c.id, c]));
  const avOf = new Map(((avs && avs.customers) || []).map((c) => [c.id, c]));
  const compOf = new Map(((comp && comp.items) || []).map((c) => [c.id, c]));
  // Ohne Auswertung lässt sich nicht filtern: alle Kunden, dazu der Hinweis.
  const withFilter = (c) => !filterKey || !sum || ((stateOf.get(c.id) || { values: {} }).values[filterKey] || 0) > 0;
  const customers = o.customers.filter(withFilter);

  // Virenschutz: Geräte ohne wirksamen Schutz (✕), sonst veraltete Signaturen (!), sonst „✓ n Geräte".
  const avCell = (c) => {
    const x = avOf.get(c.id);
    if (!x) return `<span class="muted">–</span>`;
    const href = `#/kunden/${c.id}/rmm?abschnitt=virenschutz`;
    const hard = x.noEffective + x.threatsOpen;
    if (hard) return `<a href="${href}" class="status-fail"><span aria-hidden="true">✕</span> ${hard}</a><span class="sr-only"> Geräte ohne wirksamen Virenschutz oder mit offener Bedrohung</span>`;
    if (x.outdated) return `<a href="${href}" class="status-warn"><span aria-hidden="true">!</span> ${x.outdated}</a><span class="sr-only"> Geräte mit veralteten Signaturen</span>`;
    return `<a href="${href}" class="status-ok"><span aria-hidden="true">✓</span> ${x.devices}</a><span class="sr-only"> Geräte geschützt oder ohne Befund</span>`;
  };
  // Datensicherung: Jobs mit Problemen (✕ bei Fehler/Überfällig, ! bei Warnung), sonst „✓ n Jobs".
  const bkCell = (c) => {
    const x = bkOf.get(c.id);
    if (!x) return `<span class="muted">–</span>`;
    const href = `#/kunden/${c.id}/rmm?abschnitt=datensicherung`;
    if (!x.problems) return `<a href="${href}" class="status-ok"><span aria-hidden="true">✓</span> ${x.jobs}</a><span class="sr-only"> Jobs in Ordnung</span>`;
    const hard = x.failed + x.overdue;
    return `<a href="${href}" class="status-${hard ? "fail" : "warn"}"><span aria-hidden="true">${hard ? "✕" : "!"}</span> ${x.problems}</a><span class="sr-only"> von ${x.jobs} Jobs mit Problemen</span>`;
  };
  const swCell = (c) => {
    const x = swOf.get(c.id);
    if (!x) return `<span class="muted">0</span>`;
    return `<a href="#/kunden/${c.id}/rmm?abschnitt=software-updates"${x.failed ? ' class="status-fail"' : ""}>${x.failed ? '<span aria-hidden="true">✕</span> ' : ""}${x.open}</a>${x.failed ? `<span class="sr-only">, davon ${x.failed} fehlgeschlagen</span>` : ""}`;
  };
  const num = (n, href, tone) => (n ? `<a href="${href}"${tone ? ` class="status-${tone}"` : ""}>${tone ? `<span aria-hidden="true">${tone === "fail" ? "✕" : "!"}</span> ` : ""}${n}</a>` : `<span class="muted">0</span>`);
  const compCell = (c) => {
    const x = compOf.get(c.id);
    if (!x || !x.total) return `<span class="muted">–</span>`;
    const pct = Math.round((x.compliant / x.total) * 100);
    const fails = (x.failing || []).map((f) => `${f.label} ${f.n}`).join(" · ");
    return `<a href="#/kunden/${c.id}/geraete/bericht" title="${escapeHtml(`${x.compliant} von ${x.total} Geräten konform${fails ? ` — ${fails}` : ""}`)}">${rmmStatusBadge(pct === 100 ? "ok" : pct >= 80 ? "warn" : "danger", `${pct} %`)}</a>`;
  };
  const failsText = (c) => {
    const x = compOf.get(c.id);
    return x && x.failing && x.failing.length ? x.failing.map((f) => `${f.label} ${f.n}`).join(" · ") : "";
  };
  // Text der CSV-Datei je Kunde (gleiche Spalten wie die Tabelle, Verstöße als eigene Spalte).
  const csvOf = (c) => {
    const x = compOf.get(c.id);
    const b = bkOf.get(c.id);
    const a = avOf.get(c.id);
    const s = swOf.get(c.id);
    return [c.name, c.agents, c.offline, c.hints, c.warnings, c.critical, c.updates_pending,
      ...(sw ? [s ? `${s.open}${s.failed ? ` (davon ${s.failed} fehlgeschlagen)` : ""}` : "0"] : []),
      ...(bk ? [b ? (b.problems ? `${b.problems} von ${b.jobs} Jobs mit Problemen` : `${b.jobs} Jobs in Ordnung`) : ""] : []),
      ...(avs ? [a ? (a.noEffective + a.threatsOpen ? `${a.noEffective + a.threatsOpen} ohne wirksamen Schutz oder mit Bedrohung` : a.outdated ? `${a.outdated} Signaturen veraltet` : `${a.devices} in Ordnung`) : ""] : []),
      c.unlinked,
      ...(comp ? [x && x.total ? `${Math.round((x.compliant / x.total) * 100)} %` : "", failsText(c)] : [])];
  };
  const csvData = customers.map(csvOf);

  // Mit Filter „Agent ohne Gerät" / „Inventar" führt der Name dorthin, wo es zu tun ist (Kunde › Geräte), nicht erst auf den Überblick.
  const nameHref = (c) => (filterKey === "ohne-geraet" ? `#/kunden/${c.id}/geraete?filter=ohne-geraet` : filterKey === "inventar" ? `#/kunden/${c.id}/geraete` : `#/kunden/${c.id}`);
  const rowHtml = (c, i) => {
    const st = stateOf.get(c.id);
    const fails = failsText(c);
    return `<tr class="${st ? rmmCustomerStripe(st) : "st-none"}" data-name="${escapeHtml(String(c.name).toLowerCase())}" data-i="${i}">
      <td class="st-cell" data-card="hide"></td>
      <th scope="row" data-card="title"><a class="row-link cell-name" href="${nameHref(c)}" title="${escapeHtml(c.name)}">${rmmIcon("building", 16)}<span class="dt-clip dt-clip-custname">${escapeHtml(c.name)}</span></a></th>
      <td data-label="Agenten" class="num"${comp ? "" : ' data-card="status"'}>${c.agents}</td>
      <td data-label="Offline" class="num">${num(c.offline, `#/kunden/${c.id}/geraete?filter=offline`, "warn")}</td>
      <td data-label="Hinweise" class="num">${num(c.hints, `#/kunden/${c.id}/alarme?schwere=info`, "")}</td>
      <td data-label="Warnungen" class="num">${num(c.warnings, `#/kunden/${c.id}/alarme?schwere=warning`, "warn")}</td>
      <td data-label="Fehler/Kritisch" class="num">${num(c.critical, `#/kunden/${c.id}/alarme?schwere=critical,error`, "fail")}</td>
      <td data-label="Updates ausstehend" class="num">${num(c.updates_pending, `#/kunden/${c.id}/rmm?abschnitt=updates`, "")}</td>
      ${sw ? `<td data-label="Software-Updates" class="num">${swCell(c)}</td>` : ""}
      ${bk ? `<td data-label="Datensicherung" class="num">${bkCell(c)}</td>` : ""}
      ${avs ? `<td data-label="Virenschutz" class="num">${avCell(c)}</td>` : ""}
      <td data-label="Ohne Gerät" class="num">${num(c.unlinked, `#/kunden/${c.id}/geraete?filter=ohne-geraet`, "warn")}</td>
      ${comp ? `<td data-label="Compliance" data-card="status">${compCell(c)}${fails ? `<div class="text-xs muted"><span class="dt-clip dt-clip-viol" title="${escapeHtml(fails)}">${escapeHtml(fails)}</span></div>` : ""}</td>` : ""}
    </tr>`;
  };
  const cols = ["Kunde", "Agenten", "Offline", "Hinweise", "Warnungen", "Fehler/Kritisch", "Updates ausstehend", ...(sw ? ["Software-Updates"] : []), ...(bk ? ["Datensicherung"] : []), ...(avs ? ["Virenschutz"] : []), "Ohne Gerät", ...(comp ? ["Compliance"] : [])];
  const csvCols = [...cols.slice(0, cols.length - (comp ? 1 : 0)), ...(comp ? ["Compliance", "Verstöße"] : [])];
  // Kopfzeilen dürfen umbrechen: „Fehler/Kritisch" hat sonst keine Umbruchstelle.
  const headHtml = (c) => (c === "Fehler/Kritisch" ? "Fehler/<wbr>Kritisch" : escapeHtml(c));
  const numCol = new Set(["Agenten", "Offline", "Hinweise", "Warnungen", "Fehler/Kritisch", "Updates ausstehend", "Software-Updates", "Datensicherung", "Virenschutz", "Ohne Gerät"]);
  const table = customers.length
    ? `<div class="table-wrap is-framed dt-wrap"><table class="data-table is-dense is-tight is-cards" id="rmm-cust-table">
        <caption class="sr-only">Kunden mit Agent</caption>
        <thead><tr><th class="st-cell" scope="col"><span class="sr-only">Zustandsfarbe</span></th>${cols.map((c) => `<th scope="col"${numCol.has(c) ? ' class="num dt-th-wrap"' : ""}>${headHtml(c)}</th>`).join("")}</tr></thead>
        <tbody>${customers.map((c, i) => rowHtml(c, i)).join("")}</tbody></table></div>`
    : `<div class="empty-state"><p>${filterKey ? "Bei keinem Kunden trifft dieser Filter zu." : "Noch kein Kunde mit Agent."}</p></div>`;
  view.innerHTML = `
    <div class="view-header"><div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Kunden</h1>
      <p>Alle Kunden mit Agent und ihre Zahlen nebeneinander. Jede Zahl führt in die passende Liste des Kunden.</p></div></div>
    <div class="work-body dt-body">
      ${filterKey ? rmmCustomersFilterHtml(filterKey, !sum) : ""}
      <div class="list-toolbar dt-toolbar" role="search">
        <div class="list-toolbar-filters"></div>
        <div class="list-toolbar-search"><input type="search" id="rmm-cust-table-q" placeholder="Kunde suchen" aria-label="Kunden suchen" autocomplete="off"></div>
        <div class="list-toolbar-actions"><button type="button" class="btn-icon" id="rmm-cust-csv" title="Als CSV exportieren" aria-label="Als CSV exportieren">${rmmIcon("download", 16)}</button></div>
      </div>
      ${table}
      <div class="dt-foot"><span class="text-sm muted" role="status" id="rmm-cust-foot">${customers.length} ${customers.length === 1 ? "Kunde" : "Kunden"}</span></div>
    </div>`;
  if (typeof dtFitCheck === "function") dtFitCheck();
  const q = document.getElementById("rmm-cust-table-q");
  const tbody = document.querySelector("#rmm-cust-table tbody");
  q?.addEventListener("input", () => {
    const needle = q.value.trim().toLowerCase();
    let n = 0;
    for (const tr of tbody.children) {
      const hit = !needle || tr.dataset.name.includes(needle);
      tr.hidden = !hit;
      if (hit) n += 1;
    }
    document.getElementById("rmm-cust-foot").textContent = `${n} ${n === 1 ? "Kunde" : "Kunden"}`;
  });
  document.getElementById("rmm-cust-csv")?.addEventListener("click", () => {
    // Nur die sichtbaren Zeilen (Suche), Text aus den Daten statt aus dem Markup.
    const rows = [...tbody.children].filter((tr) => !tr.hidden).map((tr) => csvData[Number(tr.dataset.i)]);
    const csv = `﻿${rmmCustomersCsv(rows, csvCols)}`;
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `kunden-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    stackDialog.notice(`${rows.length} ${rows.length === 1 ? "Zeile" : "Zeilen"} exportiert.`);
  });
}
