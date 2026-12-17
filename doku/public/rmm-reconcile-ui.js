// rmm-reconcile-ui.js — RMM › Agent-Zuordnung (früher „Abgleich") (Inventar-Abgleich, Paket P6, 2026-10-01).
//
// #/rmm/abgleich[?reiter=agenten|geraete|konflikte][&kunde=<lokale id>] — drei Reiter:
//   Unverknüpfte Agenten  Agenten ohne Doku-Gerät mit Vorschlägen (Seriennummer, Hostname, MAC);
//                         Verknüpfen, Gerät aus Agent anlegen, mit anderem Gerät verknüpfen
//   Verwaiste Geräte      Arbeitsplätze, Notebooks, Server ohne Agent; Enrollment vorbereiten,
//                         Ohne Agent (begründet); darunter die bewusst ausgenommenen Geräte
//   Konflikte             Agent zeigt auf ein Gerät, an dem schon ein anderer hängt: beide Seiten
//                         nebeneinander; behalten, umhängen, Geräte zusammenführen (vorhandener Weg)
// Daten und Regeln: rmm-reconcile-routes.js (GET /api/rmm/reconcile und die POST-Routen). Knöpfe nur
// mit rmm.agent.link (data.rights.edit) — der Server prüft trotzdem jede Handlung selbst.
//
// Klassisches Skript nach app.js (api, escapeHtml, view, setHeaderPath, stackDialog, route) und
// rmm-tools-ui.js (rmmDialog). Der reine Teil (Adresse, Reiter, Zeilen und Karten als HTML) ist
// ohne DOM geprüft (doku/rmm-reconcile-ui.test.js).
"use strict";

(function (root) {
  // Der Kopf kommt aus page-head.js: im Browser global, im Test per require.
  const pageHeadHtml = root.pageHeadHtml || (typeof require === "function" ? require("./page-head.js").pageHeadHtml : null);
  const esc = (v) => String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  const TABS = [
    { key: "agenten", label: "Unverknüpfte Agenten", count: "unlinked" },
    { key: "geraete", label: "Verwaiste Geräte", count: "orphaned" },
    { key: "konflikte", label: "Konflikte", count: "conflicts" },
  ];
  const BASE = "#/rmm/abgleich";

  function parseState(query) {
    const q = query instanceof URLSearchParams ? query : new URLSearchParams(String(query || ""));
    const tab = TABS.some((t) => t.key === q.get("reiter")) ? q.get("reiter") : "agenten";
    const raw = q.get("kunde") || "";
    const customerId = /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
    return { tab, customerId };
  }
  function hrefFor(st) {
    const p = new URLSearchParams();
    if (st.tab && st.tab !== "agenten") p.set("reiter", st.tab);
    if (st.customerId) p.set("kunde", String(st.customerId));
    const qs = p.toString();
    return qs ? `${BASE}?${qs}` : BASE;
  }
  function apiPath(st) {
    return st.customerId ? `/api/rmm/reconcile?customerId=${st.customerId}` : "/api/rmm/reconcile";
  }

  function tabsHtml(st, counts = {}) {
    return `<nav class="tabs rc-tabs" aria-label="Bereiche der Agent-Zuordnung">${TABS.map((t) => {
      const on = t.key === st.tab;
      const n = counts[t.count];
      return `<a class="tab-btn${on ? " active" : ""}" href="${esc(hrefFor({ ...st, tab: t.key }))}"${on ? ' aria-current="page"' : ""}>${esc(t.label)}${n ? ` <span class="tab-count">${n}</span>` : ""}</a>`;
    }).join("")}</nav>`;
  }

  const deviceHref = (cid, id) => `#/kunden/${cid}/geraete/${id}`;
  const agentHref = (cid, id) => `#/kunden/${cid}/geraete/agent-${id}`;
  const customerLink = (cid, name) => `<a href="#/kunden/${esc(cid)}">${esc(name)}</a>`;
  const when = (v, dateTime) => (v ? esc(dateTime(v)) : '<span class="muted">nie</span>');
  const menuCell = (label, actions, rowMenu) =>
    `<td class="row-menu-cell">${rowMenu ? rowMenu.buttonHtml(label) : ""}<span data-row-actions hidden>${actions}</span></td>`;

  // --- Unverknüpfte Agenten ------------------------------------------------------------------------

  function suggestionHtml(a, s, edit) {
    const reasons = s.reasons.map((r) => `<span class="st-text st-ok is-quiet">✓ ${esc(r.word)}</span>`).join("");
    const strength = `<span class="badge${s.strength === "hoch" ? " badge-info" : ""}">Treffer ${esc(s.strength)}</span>`;
    const taken = s.takenBy ? `<span class="badge st-warn">! belegt von ${esc(s.takenBy.hostname)}</span>` : "";
    const btn = edit && !s.takenBy
      ? `<button type="button" class="btn btn-secondary btn-sm" data-rc-link="${a.id}" data-device-key="${esc(s.deviceKey)}" data-device-name="${esc(s.name)}">Verknüpfen</button>`
      : "";
    return `<li class="cluster"><a href="${esc(deviceHref(a.customer_id, s.deviceId))}">${esc(s.name)}</a>${strength}${reasons}${taken}${btn}</li>`;
  }

  function unlinkedRowsHtml(items, { edit = false, dateTime, rowMenu = null } = {}) {
    return (items || []).map((a) => {
      const createLabel = `Gerät aus Agent anlegen${a.newType ? ` (${a.newType})` : ""}`;
      const has = a.suggestions && a.suggestions.length;
      const suggest = has
        ? `<ul class="plain-list stack-sm">${a.suggestions.map((s) => suggestionHtml(a, s, edit)).join("")}</ul>`
        : `<div class="cluster"><span class="muted">– kein Vorschlag</span>${edit
          ? `<button type="button" class="btn btn-secondary btn-sm" data-rc-create="${a.id}" data-host="${esc(a.hostname)}">${esc(createLabel)}</button>` : ""}</div>`;
      const actions = edit
        ? `${has ? `<button type="button" data-rc-create="${a.id}" data-host="${esc(a.hostname)}">${esc(createLabel)}</button>` : ""}<button type="button" data-rc-other="${a.id}" data-customer="${a.customer_id}" data-host="${esc(a.hostname)}">Mit anderem Gerät verknüpfen …</button>`
        : "";
      return `<tr>
        <td><a class="row-link" href="${esc(agentHref(a.customer_id, a.id))}">${esc(a.hostname)}</a><div class="text-xs muted">${esc(a.os || "Betriebssystem unbekannt")}</div></td>
        <td>${customerLink(a.customer_id, a.customer_name)}</td>
        <td>${when(a.last_contact, dateTime)}</td>
        <td>${suggest}</td>
        ${edit ? menuCell(`Aktionen für ${a.hostname}`, actions, rowMenu) : ""}
      </tr>`;
    }).join("");
  }
  function unlinkedTableHtml(items, opts) {
    if (!items.length) return emptyHtml("agenten");
    return `<div class="table-wrap is-framed"><table class="data-table is-dense"><thead><tr>
      <th>Agent</th><th>Kunde</th><th>Zuletzt gemeldet</th><th>Vorschlag aus der Dokumentation</th>${opts.edit ? '<th class="row-menu-cell"><span class="sr-only">Aktionen</span></th>' : ""}
    </tr></thead><tbody>${unlinkedRowsHtml(items, opts)}</tbody></table></div>`;
  }

  // --- Verwaiste Geräte ----------------------------------------------------------------------------

  // „Enrollment vorbereiten": die Installation des Kunden (RMM-Einstellungen › Installation). Mit dem
  // Recht „Enrollment verwalten" zusätzlich gleich die Installationsdatei des Standorts — der Zugang
  // entsteht beim ersten Download je Standort (server.js agent-msi), es gibt nichts weiter anzulegen.
  function enrollHtml(d, enroll) {
    const link = `<a class="btn btn-secondary btn-sm" href="#/kunden/${esc(d.customer_id)}/rmm?abschnitt=installation">Enrollment vorbereiten</a>`;
    if (!enroll) return link;
    const base = d.location_id ? `/api/locations/${d.location_id}` : `/api/customers/${d.customer_id}`;
    const where = d.location_name ? ` (${d.location_name})` : "";
    return `${link}<a class="btn btn-ghost btn-sm" href="${esc(base)}/agent-msi" download title="Installationsdatei mit dem Zugang${esc(where)}">Installationsdatei (MSI)</a>`;
  }

  function orphanRowsHtml(items, { edit = false, enroll = false, dateTime, rowMenu = null } = {}) {
    return (items || []).map((d) => `<tr>
        <td><a class="row-link" href="${esc(deviceHref(d.customer_id, d.id))}">${esc(d.name)}</a></td>
        <td>${esc(d.kind)}</td>
        <td>${customerLink(d.customer_id, d.customer_name)}</td>
        <td>${esc(d.location_name || "—")}</td>
        <td><span class="badge st-warn">– ohne Agent</span></td>
        <td>${when(d.last_seen_at, dateTime)}</td>
        ${edit ? `<td><div class="cluster">${enrollHtml(d, enroll)}</div></td>` : ""}
        ${edit ? menuCell(`Aktionen für ${d.name}`, `<button type="button" data-rc-exempt="${esc(d.key)}" data-name="${esc(d.name)}">Ohne Agent (begründet) …</button>`, rowMenu) : ""}
      </tr>`).join("");
  }
  function exemptRowsHtml(items, { edit = false, dateTime, rowMenu = null } = {}) {
    return (items || []).map((d) => `<tr>
        <td><a class="row-link" href="${esc(deviceHref(d.customer_id, d.id))}">${esc(d.name)}</a></td>
        <td>${esc(d.kind)}</td>
        <td>${customerLink(d.customer_id, d.customer_name)}</td>
        <td><span class="badge">○ bewusst ohne</span> ${esc(d.rmm_exempt_reason)}</td>
        <td>${when(d.rmm_exempt_at, dateTime)}</td>
        ${edit ? menuCell(`Aktionen für ${d.name}`, `<button type="button" data-rc-unexempt="${esc(d.key)}" data-name="${esc(d.name)}">Ausnahme aufheben</button>`, rowMenu) : ""}
      </tr>`).join("");
  }
  function orphanSectionHtml(data, opts) {
    const main = data.orphaned.length
      ? `<div class="table-wrap is-framed"><table class="data-table is-dense"><thead><tr>
          <th>Gerät</th><th>Typ</th><th>Kunde</th><th>Standort</th><th>Zustand</th><th>Zuletzt gesehen</th>${opts.edit ? '<th>Agent installieren</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th>' : ""}
        </tr></thead><tbody>${orphanRowsHtml(data.orphaned, opts)}</tbody></table></div>`
      : emptyHtml("geraete");
    const exempt = data.exempt.length
      ? `<details class="fold mt-4"><summary>Bewusst ohne Agent <span class="fold-count">(${data.exempt.length})</span></summary>
          <div class="table-wrap is-framed"><table class="data-table is-dense"><thead><tr>
            <th>Gerät</th><th>Typ</th><th>Kunde</th><th>Begründung</th><th>Seit</th>${opts.edit ? '<th class="row-menu-cell"><span class="sr-only">Aktionen</span></th>' : ""}
          </tr></thead><tbody>${exemptRowsHtml(data.exempt, opts)}</tbody></table></div></details>`
      : "";
    return main + exempt;
  }

  // --- Konflikte -----------------------------------------------------------------------------------

  const STATUS_WORDS = { active: "✓ aktiv", quarantined: "! in Quarantäne", revoked: "✕ gesperrt" };
  const norm = (v) => String(v == null ? "" : v).trim().toLowerCase();

  // Bestehend = das Gerät mit seinem jetzigen Agenten (ohne Agent: die Dokumentation), Neu = der
  // Agent mit der Konfliktmarke. `differs` nur, wenn beide Seiten etwas sagen und es abweicht.
  function compareRows(c, { dateTime }) {
    const cur = c.current;
    const doc = c.device || {};
    const x = c.agent || {};
    const rows = [
      { label: "Rechnername", current: cur ? cur.hostname : doc.name, incoming: x.hostname, compare: true },
      { label: "Betriebssystem", current: (cur && cur.os) || doc.os, incoming: x.os, compare: true },
      { label: "Seriennummer", current: (cur && cur.serial) || doc.serial, incoming: x.serial, compare: true },
      { label: "IP-Adresse", current: (cur && cur.ip_address) || doc.ip_adresse, incoming: x.ip_address, compare: true },
      { label: "MAC-Adresse", current: cur ? cur.mac_address : doc.mac_adresse, incoming: x.mac_address, compare: true },
      { label: "Zuletzt gemeldet", current: cur && cur.last_contact ? dateTime(cur.last_contact) : "", incoming: x.last_contact ? dateTime(x.last_contact) : "", compare: false },
      { label: "Zustand", current: cur ? STATUS_WORDS[cur.status] || cur.status : "– kein Agent", incoming: STATUS_WORDS[x.status] || x.status, compare: false },
    ];
    return rows.map((r) => ({
      label: r.label, current: r.current || "", incoming: r.incoming || "",
      differs: Boolean(r.compare && r.current && r.incoming && norm(r.current) !== norm(r.incoming)),
    }));
  }

  function conflictCardHtml(c, { edit = false, merge = false, dateTime } = {}) {
    const a = c.agent;
    const d = c.device;
    const rows = compareRows(c, { dateTime });
    const curHead = c.current ? `Bestehend: Gerät „${d.name}“ mit Agent „${c.current.hostname}“` : `Bestehend: Gerät „${d.name}“ (Dokumentation)`;
    const table = `<div class="table-wrap"><table class="data-table is-dense"><thead><tr>
        <th>Feld</th><th>${esc(curHead)}</th><th>${esc(`Neu gemeldet: Agent „${a.hostname}“`)}</th><th>Vergleich</th>
      </tr></thead><tbody>${rows.map((r) => `<tr><th scope="row">${esc(r.label)}</th><td>${esc(r.current || "—")}</td><td>${esc(r.incoming || "—")}</td>
        <td>${r.differs ? '<span class="badge st-warn">≠ abweichend</span>' : r.current && r.incoming && r.label !== "Zuletzt gemeldet" && r.label !== "Zustand" ? '<span class="muted">= gleich</span>' : ""}</td></tr>`).join("")}</tbody></table></div>`;
    const free = c.current ? "" : `<p class="m-0">Das Gerät ist inzwischen frei — der bisherige Agent hängt nicht mehr daran.</p>`;
    const quarantined = a.status === "quarantined";
    const buttons = [];
    if (edit) {
      if (!c.current && !quarantined) {
        buttons.push(`<button type="button" class="btn btn-primary btn-sm" data-rc-link="${a.id}" data-device-key="${esc(d.key)}" data-device-name="${esc(d.name)}">Mit „${esc(d.name)}“ verknüpfen</button>`);
      }
      buttons.push(`<button type="button" class="btn btn-secondary btn-sm" data-rc-keep="${a.id}" data-host="${esc(a.hostname)}" data-name="${esc(d.name)}">Bestehende Verknüpfung behalten</button>`);
      if (!quarantined) {
        buttons.push(`<button type="button" class="btn btn-secondary btn-sm" data-rc-move="${a.id}" data-customer="${a.customer_id}" data-host="${esc(a.hostname)}">Auf anderes Gerät umhängen …</button>`);
      }
      if (merge) buttons.push(`<a class="btn btn-ghost btn-sm" href="#/kunden/${esc(a.customer_id)}/geraete?werkzeug=dubletten">Geräte zusammenführen</a>`);
    }
    const qNote = quarantined
      ? `<p class="m-0"><span class="badge st-warn">! in Quarantäne</span> Umhängen geht erst nach der Freigabe (<a href="#/rmm/agenten">Agent-Freigaben</a>).</p>`
      : "";
    return `<section class="card rc-conflict">
      <h2 class="mt-0">${esc(a.hostname)} → ${esc(d.name)}</h2>
      <p class="mt-0 muted">${customerLink(a.customer_id, a.customer_name)} · Konflikt seit ${when(c.since, dateTime)} · Ein Agent zeigt auf ein Gerät, an dem schon ein anderer hängt.</p>
      ${table}
      <div class="stack mt-3">${free}${qNote}${buttons.length ? `<div class="cluster">${buttons.join("")}</div>` : ""}</div>
    </section>`;
  }

  // --- Leer, Seite --------------------------------------------------------------------------------

  const EMPTY = {
    agenten: ["✓ Alles zugeordnet", "Alle Agenten sind einem Gerät zugeordnet."],
    geraete: ["✓ Keine Lücken", "Jeder Arbeitsplatz, jedes Notebook und jeder Server hat einen Agenten — oder ist bewusst ohne."],
    konflikte: ["✓ Keine Konflikte", "Kein Agent zeigt auf ein Gerät, an dem schon ein anderer hängt."],
  };
  function emptyHtml(tab) {
    const [title, text] = EMPTY[tab] || EMPTY.agenten;
    return `<div class="empty-state"><h2>${esc(title)}</h2><p>${esc(text)}</p></div>`;
  }

  const INTRO = {
    agenten: "Agenten, die sich melden, aber an keinem Gerät der Dokumentation hängen. Vorschläge kommen aus Seriennummer, Hostname und MAC-Adresse desselben Kunden — verknüpft wird nur auf Knopfdruck.",
    geraete: "Arbeitsplätze, Notebooks und Server aus der Dokumentation ohne Agenten. Entweder einen Agenten installieren oder begründen, warum das Gerät ohne bleibt.",
    konflikte: "Ein Agent wurde einem Gerät zugeordnet, an dem schon ein anderer aktiver Agent hängt. Beide Seiten stehen nebeneinander.",
  };

  function pageHtml(st, data, opts) {
    const rights = data.rights || {};
    const o = { ...opts, edit: Boolean(rights.edit), enroll: Boolean(rights.enroll), merge: Boolean(rights.merge) };
    const customers = data.customers || [];
    const select = `<select id="rc-customer" aria-label="Kunde" data-search><option value="">Alle Kunden</option>${customers.map((c) =>
      `<option value="${c.id}"${st.customerId === c.id ? " selected" : ""}>${esc(c.name)}</option>`).join("")}</select>`;
    const coverage = data.coverageText
      ? `<div class="hint-bars"><div class="hint-bar" role="status"><span class="hint-bar-text"><strong>RMM-Abdeckung:</strong> ${esc(data.coverageText)}</span></div></div>`
      : "";
    const readOnly = rights.edit ? "" : `<p class="m-0 text-sm muted">Nur lesend: Verknüpfen, Anlegen und Ausnahmen brauchen das Recht „Agenten zuordnen“ (Gruppe rmm-operator).</p>`;
    let body;
    if (st.tab === "geraete") body = orphanSectionHtml(data, o);
    else if (st.tab === "konflikte") body = data.conflicts.length ? `<div class="stack">${data.conflicts.map((c) => conflictCardHtml(c, o)).join("")}</div>` : emptyHtml("konflikte");
    else body = unlinkedTableHtml(data.unlinked, o);
    const tabLabel = (TABS.find((t) => t.key === st.tab) || TABS[0]).label;
    return `${pageHeadHtml({ crumbs: [["RMM", "#/rmm"], "Agent-Zuordnung"], title: "Agent-Zuordnung", viewTitle: `${tabLabel} · Agent-Zuordnung`, intro: INTRO[st.tab] })}
      ${tabsHtml(st, data.counts)}
      <form class="list-toolbar" role="search" id="rc-toolbar"><div class="list-toolbar-filters">${select}</div></form>
      ${coverage}
      <div class="stack">${readOnly}${body}</div>`;
  }

  const api = { TABS, parseState, hrefFor, apiPath, tabsHtml, unlinkedRowsHtml, unlinkedTableHtml, orphanRowsHtml, exemptRowsHtml,
    orphanSectionHtml, compareRows, conflictCardHtml, emptyHtml, pageHtml };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuReconcile = api;
})(typeof window !== "undefined" ? window : globalThis);

// ================================================================================================
// Oberfläche (nur im Browser)
// ================================================================================================

let rcLoadSeq = 0;
let rcData = null;

async function renderRmmReconcile(query) {
  // Weder Dashboard-Reiter noch Konfigurations-Seitenleiste: die Beobachter aus rmm-fleet-ui.js und
  // rmm-admin-ui.js würden ihren Kopf sonst über diese Seite legen (alle Adressen unter #/rmm).
  if (typeof rmmTabsActive !== "undefined") rmmTabsActive = null;
  if (typeof rmmAdminActive !== "undefined") rmmAdminActive = null;
  const U = window.dokuReconcile;
  const st = U.parseState(query);
  const mine = ++rcLoadSeq;
  setHeaderPath(["RMM", "#/rmm"], "Agent-Zuordnung");
  setShellCustomer(null);
  view.innerHTML = loadingHtml("Lädt Agent-Zuordnung …");
  let data;
  try {
    data = await api(U.apiPath(st));
  } catch (err) {
    // Ein Kunde, den es nicht (mehr) gibt: dieselbe Seite ohne Filter statt einer Fehlerseite.
    if (err.status === 404 && st.customerId) {
      history.replaceState(null, "", U.hrefFor({ ...st, customerId: null }));
      return renderRmmReconcile(new URLSearchParams(U.hrefFor({ ...st, customerId: null }).split("?")[1] || ""));
    }
    throw err;
  }
  if (mine !== rcLoadSeq || !window.location.hash.startsWith("#/rmm/abgleich")) return;
  rcData = { st, data };
  view.innerHTML = U.pageHtml(st, data, { dateTime: (v) => window.stackFormat.dateTime(v), rowMenu: window.stackRowMenu || null });
  rcWire();
}

function rcReload() {
  return route();
}

function rcWire() {
  const U = window.dokuReconcile;
  document.getElementById("rc-customer")?.addEventListener("change", (e) => {
    const id = /^\d+$/.test(e.target.value) ? Number(e.target.value) : null;
    window.location.hash = U.hrefFor({ ...rcData.st, customerId: id }).slice(1);
  });
  document.getElementById("rc-toolbar")?.addEventListener("submit", (e) => e.preventDefault());
  view.addEventListener("click", rcOnClick);
}

async function rcOnClick(ev) {
  const el = ev.target.closest("[data-rc-link],[data-rc-create],[data-rc-other],[data-rc-exempt],[data-rc-unexempt],[data-rc-keep],[data-rc-move]");
  // Der Zuhörer hängt am dauerhaften view-Element (einmal, gleiche Funktion): nur auf dieser Seite handeln.
  if (!el || !view.contains(el) || !rcData || !window.location.hash.startsWith("#/rmm/abgleich")) return;
  ev.preventDefault();
  const d = el.dataset;
  if (d.rcLink) return rcLink(d.rcLink, d.deviceKey);
  if (d.rcCreate) return rcCreate(d.rcCreate, d.host);
  if (d.rcOther) return rcChooseAndLink(d.rcOther, d.customer, d.host, "Mit anderem Gerät verknüpfen");
  if (d.rcMove) return rcChooseAndLink(d.rcMove, d.customer, d.host, "Auf anderes Gerät umhängen");
  if (d.rcExempt) return rcExempt(d.rcExempt, d.name);
  if (d.rcUnexempt) return rcUnexempt(d.rcUnexempt, d.name);
  if (d.rcKeep) return rcKeep(d.rcKeep, d.host, d.name);
  return undefined;
}

async function rcPost(path, body) {
  return api(path, { method: "POST", body: JSON.stringify(body || {}) });
}

async function rcLink(agentId, deviceKey) {
  try {
    await rcPost(`/api/rmm/agents/${encodeURIComponent(agentId)}/link`, { deviceKey });
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  await rcReload();
}

async function rcCreate(agentId, host) {
  let out;
  try {
    out = await rcPost(`/api/rmm/agents/${encodeURIComponent(agentId)}/create-device`);
  } catch (err) {
    // Gibt es das Gerät schon (Identität), anbieten, stattdessen dort zu verknüpfen.
    if (err.status === 409 && err.data && err.data.reason === "exists" && err.data.existingDeviceKey) {
      if (await stackDialog.confirm(`${err.message}\n\nJetzt den Agenten „${host}“ mit diesem Gerät verknüpfen?`, { title: "Gerät gibt es schon", confirmLabel: "Verknüpfen" })) {
        await rcLink(agentId, err.data.existingDeviceKey);
      }
      return;
    }
    stackDialog.error(err.message);
    return;
  }
  stackDialog.notice(`Gerät „${out.deviceName}“ angelegt und mit dem Agenten verknüpft.`);
  await rcReload();
}

// Freies Doku-Gerät desselben Kunden wählen (Konflikt umhängen, oder kein passender Vorschlag).
async function rcChooseAndLink(agentId, customerId, host, title) {
  const list = (rcData.data.freeDevices || {})[customerId] || [];
  if (!list.length) {
    stackDialog.notice("Bei diesem Kunden gibt es kein Doku-Gerät ohne Agent. „Gerät aus Agent anlegen“ legt eins an.");
    return;
  }
  const answer = await rmmDialog(`
    <h2>${escapeHtml(title)}</h2>
    <form id="rc-choose-form" class="stack">
      <p class="m-0 muted">Agent ${escapeHtml(host)} — nur Geräte desselben Kunden ohne Agent.</p>
      <div class="field"><label for="rc-choose">Gerät</label>
        <select id="rc-choose" data-search required>${list.map((d) => `<option value="${escapeHtml(d.key)}">${escapeHtml(d.name)}${d.type ? ` · ${escapeHtml(d.type)}` : ""}${d.location ? ` · ${escapeHtml(d.location)}` : ""}</option>`).join("")}</select></div>
      <div class="cluster"><button type="submit" class="btn btn-primary">Verknüpfen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "rc-choose-form", (form) => form.querySelector("#rc-choose").value);
  if (!answer) return;
  await rcLink(agentId, answer);
}

async function rcExempt(key, name) {
  const reason = await stackDialog.prompt(`Warum bleibt „${name}“ ohne Agent? (z. B. Messrechner ohne Netz, Leihgerät)`, { title: "Ohne Agent (begründet)", maxLength: 300, confirmLabel: "Speichern" });
  if (reason === null) return;
  try {
    await rcPost(`/api/rmm/devices/${encodeURIComponent(key)}/rmm-exempt`, { exempt: true, reason });
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  await rcReload();
}

async function rcUnexempt(key, name) {
  if (!(await stackDialog.confirm(`Ausnahme für „${name}“ aufheben? Das Gerät steht danach wieder unter „Verwaiste Geräte“.`, { title: "Ausnahme aufheben", confirmLabel: "Aufheben" }))) return;
  try {
    await rcPost(`/api/rmm/devices/${encodeURIComponent(key)}/rmm-exempt`, { exempt: false });
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  await rcReload();
}

async function rcKeep(agentId, host, deviceName) {
  if (!(await stackDialog.confirm(`Die bestehende Verknüpfung von „${deviceName}“ bleibt. Der Agent „${host}“ steht danach ohne Gerät unter „Unverknüpfte Agenten“.`, { title: "Bestehende Verknüpfung behalten", confirmLabel: "Behalten" }))) return;
  try {
    await rcPost(`/api/rmm/agents/${encodeURIComponent(agentId)}/conflict/keep`);
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  await rcReload();
}
