// rmm-dashboard-ui.js — RMM › RMM-Lagebild: Überblick (#/rmm) und Kunden mit Agent (#/rmm/kunden)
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

// Das Suchfeld lohnt erst bei mehr als fünf Kunden (DK-07): darunter ist die Liste kürzer als das Feld.
const RMM_CUST_SEARCH_MIN = 5;
function rmmCustomerListCardHtml(sum) {
  const list = sum.customers || [];
  return `<section class="card is-fill">
    <div class="card-head"><h2>Kunden</h2><span class="card-meta" id="rmm-cust-count" role="status">${list.length} ${list.length === 1 ? "Ergebnis" : "Ergebnisse"}</span></div>
    ${list.length > RMM_CUST_SEARCH_MIN ? `<div class="card-tools"><label class="sr-only" for="rmm-cust-q">Nach Kunden suchen</label><input id="rmm-cust-q" type="search" placeholder="Nach Kunden suchen" autocomplete="off"></div>` : ""}
    <div class="card-scroll">${list.length
      ? `<ul class="stripe-list" id="rmm-cust-list">${list.map(rmmCustomerListRowHtml).join("")}</ul><p class="muted text-sm m-0" id="rmm-cust-none" hidden>Kein Kunde passt zur Suche.</p>`
      : `<div class="empty-state"><p>Noch kein Kunde mit Agent. Einen Agenten installierst du beim Kunden unter „RMM für diesen Kunden“ › Agent installieren.</p><a class="btn btn-secondary" href="#/kunden">Kunden öffnen</a></div>`}</div>
    ${list.length ? `<p class="text-sm m-0"><a class="row-link" href="#/rmm/kunden">Alle Zahlen je Kunde nebeneinander</a></p>` : ""}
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

// Leere Flotte (DK-07): kein Agent bei irgendeinem Kunden. Statt sechs leerer Karten und einer Spalte voller Nullen steht eine Einstiegskarte
// mit der einen Handlung da; Bedenkzeit und Neu gemeldet erscheinen nur, wenn sie etwas zu tun geben.
function rmmFleetEmpty(sum) {
  const b = sum && sum.buckets;
  return !!b && b.ok + b.warning + b.critical + b.offline === 0;
}
function rmmFirstAgentCardHtml() {
  return `<section class="card" id="rmm-first-agent">
    <div class="card-head"><h2>Noch kein Gerät mit Agent</h2></div>
    <p class="mt-0">Das RMM-Lagebild füllt sich, sobald der erste Rechner meldet. So kommt er hierher:</p>
    <ol class="measure">
      <li>Kunden öffnen und den Kunden wählen.</li>
      <li>Im Reiter Geräte unter „Werkzeuge“ den Punkt „Agent installieren“ wählen und das Installationspaket laden.</li>
      <li>Das Paket auf dem Rechner ausführen; er erscheint danach hier und in der Geräteliste.</li>
    </ol>
    <div class="actions"><a class="btn btn-primary" href="#/kunden">Kunden öffnen</a></div>
  </section>`;
}

// Bedenkzeit-Warteschlange: die Karte steht immer da (der einzige Ort zum Abbrechen); wartet nichts, sagt sie es in einer Zeile.
function rmmHoldsCardHtml(holds) {
  if (!holds) return "";
  const focusId = typeof holdFocusId === "function" ? holdFocusId() : null;
  if (!holds.items.length) {
    const text = focusId
      ? "Dieser Antrag wartet nicht mehr — er ist schon ausgeführt oder abgebrochen. Der Verlauf steht im Änderungsverlauf."
      : `<span aria-hidden="true">✓</span> Keine Aktion wartet.${holds.holdMinutes ? ` Riskante Aktionen laufen erst nach ${holds.holdMinutes} Minuten; bis dahin lassen sie sich hier abbrechen.` : ""}`;
    return `<section class="card"><div class="card-head"><h2>Bedenkzeit</h2></div><p class="m-0 muted">${text}</p></section>`;
  }
  const rows = holds.items.map((h) => `<li class="rel-item gap-3 flex-wrap" data-hold-row="${h.id}"${String(h.id) === String(focusId) ? ' aria-current="true"' : ""}>
    <div>
      <strong>${escapeHtml(h.summary)}</strong>
      <div class="text-xs muted">${h.customer_id ? `<a href="#/kunden/${h.customer_id}/rmm?abschnitt=bedenkzeit">${escapeHtml(h.customer_name || "")}</a> · ` : ""}${escapeHtml(h.risk_label || h.risk_class || "")} · ${escapeHtml(h.requested_by)}, ${window.stackFormat.dateTime(h.requested_at)}</div>
      <div class="text-xs">${holdBadgeHtml(h.hold_until)}${h.notify_error ? ` <span class="badge st-crit" title="${escapeHtml(h.notify_error)}">! Nachricht nicht zugestellt</span>` : ""}</div>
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
      <div><span class="badge st-warn">! Freigabe</span>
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
    view.innerHTML = rmmNoAccessHtml("RMM-Lagebild");
    return;
  }
  const token = dpRouteToken();
  view.innerHTML = loadingHtml("Lädt RMM-Lagebild …");
  // Die Auswertung (fleet-summary) und die Übersicht dürfen ausfallen: dann sagt es die Seite auf Deutsch, und die Karten
  // Bedenkzeit (der einzige Ort zum Abbrechen) und Neu gemeldet bleiben nutzbar (Review M5).
  const [sum, o, flagState, actions, pending, holds, health, grundschutz] = await Promise.all([
    rmmFleetSummary().catch(() => null),
    api("/api/rmm/overview").catch(() => null),
    api("/api/rmm/flags").catch(() => null),
    api("/api/rmm/actions-summary?days=7").catch(() => null),
    api("/api/rmm/agents/pending").catch(() => null),
    api("/api/rmm/holds").catch(() => null),
    // Gesundheitsscore (Paket D1): Verteilung und schlechteste zehn Geräte; fällt er aus, fehlt nur die Karte.
    api("/api/rmm/health-score/overview").catch(() => null),
    // Grundschutz (Paket G2): Abweichungen hoch über alle Kunden; fällt er aus, fehlt nur die Karte.
    api("/api/rmm/grundschutz/overview").catch(() => null),
  ]);
  if (dpRouteMoved(token)) return;
  setHeaderPath("RMM");
  // Schlüssel wie im Katalog (rmm-health-map.js, Zeilen der Art config); ein anderer ließe die Zeile lautlos entfallen.
  const extra = sum ? { checks: o ? o.checks : undefined, gruppen: o ? o.groups.length : undefined, customersWith: rmmCustomersWith(sum) } : {};
  view.innerHTML = `
    ${rmmDashHead("lagebild", { introHtml: `${escapeHtml("Alle Kunden auf einen Blick. Jede Zahl führt zur passenden Geräteliste.")}`, })}
    <div class="rmm-banners">${notausBannerHtml(flagState)}${o ? intakeBannerHtml(o.intake) : ""}</div>
    <div class="work-body is-fit">
      ${sum && rmmFleetEmpty(sum) ? `<div class="work-cols">
        <div class="work-col is-scroll">${rmmFirstAgentCardHtml()}${holds && holds.items.length ? rmmHoldsCardHtml(holds) : ""}${pending && (pending.items || []).length ? rmmNewAgentsCardHtml(pending) : ""}</div>
      </div>` : `<div class="work-cols cols-3">
        <div class="work-col">${sum ? rmmCustomerListCardHtml(sum) : rmmSummaryFailedHtml("Die Kundenliste")}</div>
        <div class="work-col is-scroll">
          ${sum ? rmmBucketCardHtml(sum, { scope: "global" }) : rmmSummaryFailedHtml("Betriebszustand und Gerätegesundheit")}
          ${health && window.dokuHealthScore ? window.dokuHealthScore.overviewCardHtml(health) : ""}
          ${grundschutz && window.dokuGrundschutz ? window.dokuGrundschutz.overviewCardHtml(grundschutz) : ""}
          ${sum ? rmmProblemCardHtml(sum, { scope: "global", extra }) : ""}
        </div>
        <div class="work-col is-scroll">
          ${rmmActionsCardHtml(actions, { scope: "global" })}
          ${rmmHoldsCardHtml(holds)}
          ${rmmNewAgentsCardHtml(pending)}
        </div>
      </div>`}
    </div>`;
  rmmWireDashboard(view);
}

// --- Kunden ----------------------------------------------------------------------------------------

function rmmCustomersFilterHtml(key, unavailable = false) {
  const label = window.dokuRmmHealth.filterLabel(key);
  const text = unavailable ? "kann gerade nicht angewendet werden (die Auswertung ist nicht erreichbar) — alle Kunden" : "Kunden, bei denen es zutrifft";
  return `<div class="hint-bars"><div class="hint-bar${unavailable ? " st-warn" : ""}" role="status"><span class="hint-bar-text"><strong>Filter:</strong> ${escapeHtml(label)} — ${text}</span>
    <a class="btn btn-secondary btn-sm" href="#/rmm/kunden">Filter entfernen</a></div></div>`;
}

// Zeilen als Text für die CSV-Datei (Semikolon, BOM — wie die Gerätetabelle).
function rmmCustomersCsv(rows, head) {
  const cell = window.dokuDeviceTable.csvCell;
  return [head.map(cell).join(";"), ...rows.map((r) => r.map(cell).join(";"))].join("\r\n");
}

async function renderRmmCustomers(query) {
  if (!can("rmm.view")) {
    view.innerHTML = rmmNoAccessHtml("Kunden mit Agent");
    return;
  }
  const token = dpRouteToken();
  view.innerHTML = loadingHtml("Lädt Kunden …");
  const H = window.dokuRmmHealth;
  const filterKey = query && H.CUSTOMER_FILTERS.includes(query.get("filter")) ? query.get("filter") : "";
  const [o, sum, swRaw, bkRaw, avRaw, comp, groupData] = await Promise.all([
    api("/api/rmm/overview"),
    rmmFleetSummary().catch(() => null),
    // Software-Updates, Datensicherung, Virenschutz: dürfen fehlen, dann ohne Spalte.
    api("/api/rmm/swupdates/summary").catch(() => null),
    api("/api/rmm/backups/summary").catch(() => null),
    api("/api/rmm/av/summary").catch(() => null),
    api("/api/rmm/compliance").catch(() => null),
    // Kundengruppen aus dem Kundenstamm (Mehrfachauswahl-Filter); fehlt die Auskunft, gibt es den Filter einfach nicht.
    window.dokuCustomerGroups.load(api),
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
  // Gruppenfilter (?gruppe=a,b): läuft im Browser über die Zeilen, die Zahlen bleiben die des Kunden.
  const GF = window.dokuCustomerGroups;
  let groupSel = GF.knownOnly(GF.parseIds(query && query.get("gruppe")), groupData ? groupData.groups : []);

  // Zahlen je Kunde: dieselben Definitionen wie auf dem Dashboard (Auswertung fleet-summary: Geräte mit dem Merker, nicht Agenten
  // oder Jobs) und dieselben Ziele (rmm-health-map.js hrefFor) — Zahl = Zeilen der Liste (Abnahme M3). Fehlt die Auswertung,
  // stehen die Zahlen der Übersicht da, die Ziele bleiben.
  const model = (c) => {
    const st = stateOf.get(c.id);
    const s = swOf.get(c.id);
    const b = bkOf.get(c.id);
    const a = avOf.get(c.id);
    const v = (key, fallback) => (st ? st.values[key] || 0 : fallback || 0);
    return {
      st, agents: st ? st.agents.total : c.agents,
      offline: v("offline", c.offline), hints: v("alarme-hinweis", c.hints), warnings: v("alarme-warnung", c.warnings), critical: v("alarme-kritisch", c.critical),
      updates: v("updates", c.updates_pending),
      swUpdates: v("sw-updates", s ? s.open : 0), swDevices: st ? st.counts["sw-updates"] || 0 : 0, swFailed: v("sw-fehler", s ? s.failed : 0),
      bkFail: v("backup", b ? b.failed + b.overdue : 0), bkWarn: v("backup-warnung", b ? b.warning : 0),
      avNone: v("av-fehlt", a ? a.noEffective : 0), avThreat: v("av-bedrohung", a ? a.threatsOpen : 0), avOld: v("av-veraltet", a ? a.outdated : 0),
      unlinked: v("ohne-geraet", c.unlinked),
    };
  };
  const hrefOf = (c, key) => H.hrefFor("customer", key, { customerId: c.id, can });
  const GLYPH = { fail: "✕", warn: "!", off: "○" };
  // Zahl als Link in die Liste; Null ist gedämpft. what = Wort dazu (Vorlesehilfe und Tooltip), nie nur Farbe: Zeichen + Zahl.
  const num = (n, href, tone, what) => {
    if (!n) return `<span class="muted">0</span>`;
    const cls = tone ? ` class="st-text st-${tone === "off" ? "none" : tone === "fail" ? "crit" : tone}"` : "";
    const body = `${tone ? `<span aria-hidden="true">${GLYPH[tone]}</span> ` : ""}${n}`;
    const title = what ? ` title="${escapeHtml(`${n} ${what}`)}"` : "";
    return `<a href="${href}"${cls}${title}>${body}</a>${what ? `<span class="sr-only"> ${escapeHtml(what)}</span>` : ""}`;
  };
  // Software-Updates: Pakete (wie auf dem Dashboard), die Liste zeigt die Geräte dazu; der Tooltip nennt beide Zahlen.
  const swCell = (c, m) => {
    if (!m.st && !swOf.get(c.id)) return `<span class="muted">0</span>`;
    const on = m.swDevices ? ` auf ${m.swDevices} ${m.swDevices === 1 ? "Gerät" : "Geräten"}` : "";
    const cell = num(m.swUpdates, hrefOf(c, "sw-updates"), m.swFailed ? "fail" : "", `ausstehende Software-Updates${on}${m.swFailed ? `, ${m.swFailed} ${m.swFailed === 1 ? "Gerät" : "Geräte"} mit fehlgeschlagenem Update` : ""}`);
    // Die Liste zeigt die Geräte, die Zahl die Updates: die Einheit steht sichtbar darunter, damit Zahl und Liste nicht widersprüchlich wirken.
    return m.swUpdates && m.swDevices ? `${cell}<div class="text-xs muted">auf ${m.swDevices} ${m.swDevices === 1 ? "Gerät" : "Geräten"}</div>` : cell;
  };
  // Datensicherung: Geräte mit fehlgeschlagener/überfälliger Sicherung (✕), sonst mit Warnung (!), sonst „✓ n Jobs".
  const bkCell = (c, m) => {
    const x = bkOf.get(c.id);
    if (m.bkFail) return num(m.bkFail, hrefOf(c, "backup"), "fail", "Geräte mit fehlgeschlagener oder überfälliger Datensicherung");
    if (m.bkWarn) return num(m.bkWarn, hrefOf(c, "backup-warnung"), "warn", "Geräte mit Datensicherung mit Warnung");
    if (!x) return `<span class="muted">–</span>`;
    return `<a href="#/kunden/${c.id}/rmm?abschnitt=datensicherung" class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> ${x.jobs}</a><span class="sr-only"> Jobs in Ordnung</span>`;
  };
  // Virenschutz: Geräte ohne wirksamen Schutz (✕), mit aktiver Bedrohung (✕ + Wort), sonst mit veralteten Signaturen (!), sonst „✓ n Geräte".
  const avCell = (c, m) => {
    const x = avOf.get(c.id);
    const hard = [];
    if (m.avNone) hard.push(num(m.avNone, hrefOf(c, "av-fehlt"), "fail", "Geräte ohne wirksamen Virenschutz"));
    if (m.avThreat) hard.push(`${num(m.avThreat, hrefOf(c, "av-bedrohung"), "fail", "Geräte mit aktiver Bedrohung")} <span class="text-xs">Bedrohung</span>`);
    if (hard.length) return hard.map((h) => `<div>${h}</div>`).join("");
    if (m.avOld) return num(m.avOld, hrefOf(c, "av-veraltet"), "warn", "Geräte mit veralteten Signaturen");
    if (!x) return `<span class="muted">–</span>`;
    return `<a href="#/kunden/${c.id}/rmm?abschnitt=virenschutz" class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> ${x.devices}</a><span class="sr-only"> Geräte geschützt oder ohne Befund</span>`;
  };
  // Hardwarealter: Geräte über fünf Jahre je Kunde, die Zahl führt in die Gerätetabelle mit dem Filter. Die Spalte gibt es nur,
  // wenn irgendwo ein Anschaffungsdatum gepflegt ist; ohne Datum bei diesem Kunden steht ein Strich statt einer 0.
  const hwOn = o.customers.some((c) => (c.hw_dated || 0) > 0);
  const hwCell = (c) => (c.hw_dated ? num(c.hw_old || 0, `#/kunden/${c.id}/geraete?alter=5`, "warn", "Geräte älter als 5 Jahre") : `<span class="muted">–</span>`);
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
  // Text der CSV-Datei je Kunde (gleiche Spalten und Zahlen wie die Tabelle, Verstöße als eigene Spalte).
  const csvOf = (c) => {
    const x = compOf.get(c.id);
    const m = model(c);
    const b = bkOf.get(c.id);
    const a = avOf.get(c.id);
    const devs = (n) => `${n} ${n === 1 ? "Gerät" : "Geräte"}`;
    const swText = `${m.swUpdates}${m.swDevices ? ` auf ${devs(m.swDevices)}` : ""}${m.swFailed ? ` (${devs(m.swFailed)} mit fehlgeschlagenem Update)` : ""}`;
    const bkText = m.bkFail ? `${devs(m.bkFail)} mit fehlgeschlagener oder überfälliger Sicherung` : m.bkWarn ? `${devs(m.bkWarn)} mit Warnung` : b ? `${b.jobs} Jobs in Ordnung` : "";
    const avParts = [m.avNone ? `${devs(m.avNone)} ohne wirksamen Schutz` : "", m.avThreat ? `${devs(m.avThreat)} mit Bedrohung` : ""].filter(Boolean);
    const avText = avParts.length ? avParts.join(", ") : m.avOld ? `${devs(m.avOld)} Signaturen veraltet` : a ? `${a.devices} in Ordnung` : "";
    return [c.name, m.agents, m.offline, m.hints, m.warnings, m.critical, m.updates,
      ...(sw ? [swText] : []), ...(bk ? [bkText] : []), ...(avs ? [avText] : []), m.unlinked,
      ...(hwOn ? [c.hw_dated ? c.hw_old || 0 : ""] : []),
      ...(comp ? [x && x.total ? `${Math.round((x.compliant / x.total) * 100)} %` : "", failsText(c)] : [])];
  };
  const csvData = customers.map(csvOf);

  // Mit Filter „Agent ohne Gerät" / „In Quarantäne" / „Inventar" führt der Name dorthin, wo es zu tun ist (Kunde › Geräte), nicht erst auf den Überblick.
  const nameHref = (c) => (filterKey === "ohne-geraet" || filterKey === "quarantaene" ? `#/kunden/${c.id}/geraete?filter=${filterKey}` : filterKey === "inventar" ? `#/kunden/${c.id}/geraete` : `#/kunden/${c.id}`);
  const rowHtml = (c, i) => {
    const st = stateOf.get(c.id);
    const m = model(c);
    const fails = failsText(c);
    return `<tr class="${st ? rmmCustomerStripe(st) : "st-none"}" data-name="${escapeHtml(String(c.name).toLowerCase())}" data-customer-id="${c.id}" data-i="${i}">
      <td class="st-cell" data-card="hide"></td>
      <th scope="row" data-card="title"><a class="row-link cell-name" href="${nameHref(c)}" title="${escapeHtml(c.name)}">${rmmIcon("building", 16)}<span class="dt-clip dt-clip-custname">${escapeHtml(c.name)}</span></a></th>
      <td data-label="Agenten" class="num"${comp ? "" : ' data-card="status"'}>${m.agents}</td>
      <td data-label="Offline" class="num">${num(m.offline, hrefOf(c, "offline"), "off", "Geräte offline")}</td>
      <td data-label="Hinweise" class="num">${num(m.hints, hrefOf(c, "alarme-hinweis"), "", "offene Hinweise")}</td>
      <td data-label="Warnungen" class="num">${num(m.warnings, hrefOf(c, "alarme-warnung"), "warn", "offene Warnungen")}</td>
      <td data-label="Fehler/Kritisch" class="num">${num(m.critical, hrefOf(c, "alarme-kritisch"), "fail", "offene kritische Alarme und Fehler")}</td>
      <td data-label="Updates ausstehend" class="num">${num(m.updates, hrefOf(c, "updates"), "", "ausstehende Windows-Updates (Gerät × Update)")}</td>
      ${sw ? `<td data-label="Software-Updates" class="num">${swCell(c, m)}</td>` : ""}
      ${bk ? `<td data-label="Datensicherung" class="num">${bkCell(c, m)}</td>` : ""}
      ${avs ? `<td data-label="Virenschutz" class="num">${avCell(c, m)}</td>` : ""}
      <td data-label="Ohne Gerät" class="num">${num(m.unlinked, hrefOf(c, "ohne-geraet"), "warn", "Agenten ohne Gerät")}</td>
      ${hwOn ? `<td data-label="> 5 Jahre" class="num">${hwCell(c)}</td>` : ""}
      ${comp ? `<td data-label="Compliance" data-card="status">${compCell(c)}${fails ? `<div class="text-xs muted"><span class="dt-clip dt-clip-viol" title="${escapeHtml(fails)}">${escapeHtml(fails)}</span></div>` : ""}</td>` : ""}
    </tr>`;
  };
  const cols = ["Kunde", "Agenten", "Offline", "Hinweise", "Warnungen", "Fehler/Kritisch", "Updates ausstehend", ...(sw ? ["Software-Updates"] : []), ...(bk ? ["Datensicherung"] : []), ...(avs ? ["Virenschutz"] : []), "Ohne Gerät", ...(hwOn ? ["> 5 Jahre"] : []), ...(comp ? ["Compliance"] : [])];
  const csvCols = [...cols.slice(0, cols.length - (comp ? 1 : 0)), ...(comp ? ["Compliance", "Verstöße"] : [])];
  // Kopfzeilen dürfen umbrechen: „Fehler/Kritisch" hat sonst keine Umbruchstelle.
  const headHtml = (c) => (c === "Fehler/Kritisch" ? "Fehler/<wbr>Kritisch" : escapeHtml(c));
  const numCol = new Set(["Agenten", "Offline", "Hinweise", "Warnungen", "Fehler/Kritisch", "Updates ausstehend", "Software-Updates", "Datensicherung", "Virenschutz", "Ohne Gerät", "> 5 Jahre"]);
  const table = customers.length
    ? `<div class="table-wrap is-framed dt-wrap"><table class="data-table is-dense is-tight is-cards" id="rmm-cust-table">
        <caption class="sr-only">Kunden mit Agent</caption>
        <thead><tr><th class="st-cell" scope="col"><span class="sr-only">Zustandsfarbe</span></th>${cols.map((c) => `<th scope="col"${numCol.has(c) ? ' class="num dt-th-wrap"' : ""}>${headHtml(c)}</th>`).join("")}</tr></thead>
        <tbody>${customers.map((c, i) => rowHtml(c, i)).join("")}</tbody></table></div>`
    : `<div class="empty-state"><p>${filterKey ? "Bei keinem Kunden trifft dieser Filter zu." : "Noch kein Kunde mit Agent. Einen Agenten installierst du beim Kunden unter „RMM für diesen Kunden“ › Agent installieren."}</p>${filterKey ? "" : `<a class="btn btn-secondary" href="#/kunden">Kunden öffnen</a>`}</div>`;
  view.innerHTML = `
    ${rmmDashHead("kunden", { introHtml: `Alle Kunden mit Agent und ihre Zahlen nebeneinander — dieselben wie im RMM-Lagebild. Jede Zahl führt in die passende Liste des Kunden.`, })}
    <div class="work-body dt-body">
      ${filterKey ? rmmCustomersFilterHtml(filterKey, !sum) : ""}
      <div class="list-toolbar dt-toolbar" role="search">
        <div class="list-toolbar-filters" id="rmm-cust-groups"></div>
        <div class="list-toolbar-search"><input type="search" id="rmm-cust-table-q" placeholder="Kunde suchen" aria-label="Kunden suchen" autocomplete="off"></div>
        <div class="list-toolbar-actions"><button type="button" class="btn-icon" id="rmm-cust-csv" title="Als CSV exportieren" aria-label="Als CSV exportieren">${rmmIcon("download", 16)}</button></div>
      </div>
      ${table}
      <div class="dt-foot"><span class="text-sm muted" role="status" id="rmm-cust-foot">${customers.length} ${customers.length === 1 ? "Kunde" : "Kunden"}</span></div>
    </div>`;
  if (typeof dtFitCheck === "function") dtFitCheck();
  const q = document.getElementById("rmm-cust-table-q");
  const tbody = document.querySelector("#rmm-cust-table tbody");
  // Suche und Gruppenfilter wirken zusammen; die Zeile bleibt, wenn beides passt (CSV und Zähler lesen tr.hidden).
  const applyRowFilters = () => {
    if (!tbody) return;
    const needle = q ? q.value.trim().toLowerCase() : "";
    let n = 0;
    for (const tr of tbody.children) {
      const hit = (!needle || tr.dataset.name.includes(needle)) && GF.matches(tr.dataset.customerId, groupSel, groupData && groupData.members);
      tr.hidden = !hit;
      if (hit) n += 1;
    }
    document.getElementById("rmm-cust-foot").textContent = `${n} ${n === 1 ? "Kunde" : "Kunden"}`;
  };
  q?.addEventListener("input", applyRowFilters);
  const groupHost = document.getElementById("rmm-cust-groups");
  if (groupHost && groupData && groupData.groups.length) {
    GF.mount(groupHost, {
      groups: groupData.groups, selected: groupSel, label: "Kundengruppe",
      onChange: (ids) => {
        groupSel = ids;
        // Adresse mitführen (Lesezeichen, Zurück): ?gruppe=… neben einem vorhandenen ?filter=…
        const p = new URLSearchParams(location.hash.split("?")[1] || "");
        if (ids.length) p.set("gruppe", GF.serializeIds(ids)); else p.delete("gruppe");
        history.replaceState(null, "", `#/rmm/kunden${p.toString() ? `?${p}` : ""}`);
        applyRowFilters();
      },
    });
  }
  applyRowFilters();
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
