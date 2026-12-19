// customer-overview-ui.js — Kunde › Überblick (#/kunden/:id) (Ninja-Umbau Welle 2, Paket C, 2026-09-30).
//
// Drei Spalten (`.work-body.is-fit`, `.work-cols.cols-3`): links die Geräte des Kunden (schlimmste zuerst,
// Suche, Zustand und Verbindung, Klick → Geräteseite), in der Mitte Geräte-Betriebszustand und
// Gerätegesundheit des Kunden (jede Zahl führt in die gefilterte Geräteliste) und die Geräte nach Typ,
// rechts Ausgeführte Aktionen des Kunden, die Karte Dokumentation (Reifegrad mit Prüfliste und alle
// bisherigen Kacheln), Standorte (mit Importieren je Standort), ablaufende Lizenzen und letzte Änderungen.
// Ohne rmm.view: nur der Dokumentationsteil, auf drei Spalten verteilt (keine leere Spalte).
//
// Zustand, Karten und Ziele kommen aus rmm-fleet-ui.js und public/rmm-health-map.js — dieselben wie im
// RMM-Dashboard. Kopf und Reiter setzt withCustomerTabs (customer-tabs-ui.js). Geladen NACH app.js.

// --- Geräteliste ------------------------------------------------------------------------------------

// Eine Zeile je Maschine wie in Kunde › Geräte (Doku-Geräte, Agenten ohne Gerät, Schrankgeräte), mit
// Zustand aus dem Lagebild; ohne RMM-Recht (rmm: false) nur die dokumentierten Geräte, Zustand „nur mit RMM-Recht“ statt
// „ohne Agent“, ohne Verbindung und Alarme – nie der letzte Lauf des Collectors (Review Welle I, wie Kunde › Geräte).
function coDeviceRows({ devices, agents, fileItems, fleetItems, customerId, rmm = true }) {
  const M = window.dokuDeviceListMerge;
  const P = window.dokuDevicePage;
  const deviceIds = new Set(devices.map((d) => d.id));
  const liveAgents = (agents || []).filter((a) => a.general_device_id == null || deviceIds.has(a.general_device_id));
  const racks = (fileItems || []).filter((i) => i.source === "rack")
    .map((i) => ({ id: Number(String(i.key).slice(1)), name: i.name, kind: i.kind, location: i.location, rackName: i.rackName || "" }));
  const merged = M.mergeDeviceRows(
    devices.map((d) => ({ id: d.id, name: d.name, type: d.geraetetyp || "", location: d.location_name || "", tags: d.tags || [] })),
    liveAgents.map(toMergeAgent), racks);
  const byDevice = new Map(devices.map((d) => [d.id, d]));
  const byAgent = new Map((agents || []).map((a) => [a.id, a]));
  const byFleet = new Map((fleetItems || []).map((i) => [i.id, i]));
  return merged.map((r) => {
    const d = r.deviceId != null ? byDevice.get(r.deviceId) : null;
    const a = r.agentId != null ? byAgent.get(r.agentId) : null;
    const fleet = r.deviceId != null ? byFleet.get(r.deviceId) || null : null;
    const rack = r.rackDeviceId != null;
    const health = rack
      ? { st: "st-none", sign: "–", word: "nur Schrank" }
      : P.healthOf({ rmm, hasAgent: Boolean(a), pending: Boolean(a && a.approval_pending_at), fleet, contact: a ? dtContactOf(a) : null, worstAlert: d && d.open_alerts ? "warning" : null });
    const conn = !rmm ? { dot: "is-never", label: "" } : a ? agentContact(a) : d ? deviceStatus(d, null) : { dot: "is-never", label: "" };
    const os = (fleet && fleet.os) || (d && d.os) || (a && a.os) || "";
    return {
      // Typname statt Schlüssel („Patchfeld“ statt „patchpanel“, Design-Welle 5 TX-05); der Schlüssel bleibt für das Symbol (kind).
      key: r.key, name: r.name, health, os, type: typeof typeLabel === "function" ? typeLabel(r.type) : r.type || "",
      kind: P.kindOf(r.type, os),
      dev: r.deviceId != null ? String(r.deviceId) : r.agentId != null ? `agent-${r.agentId}` : `r${r.rackDeviceId}`,
      rowKind: r.deviceId != null ? "device" : rack ? "rack" : "agent",
      connection: { dot: conn.dot, label: a || (d && d.last_seen_at) ? conn.label : "" },
      issue: fleet && fleet.issues && fleet.issues[0] ? fleet.issues[0].text : "",
      alerts: d && rmm ? d.open_alerts || 0 : 0,
      customerId,
    };
  });
}

// Dritte Zeile einer Geräteliste: Zustand (Zeichen + Wort) und was dazu zu wissen ist — der erste Befund,
// sonst die Verbindung. Ein Gerät, das offline ist, sagt es mit seiner Verbindung („Offline seit 4 Tagen").
function coDeviceStatusHtml(r) {
  const h = r.health;
  if (h.st === "st-off" && r.connection.label) return `<span class="dp-health ${h.st}"><span aria-hidden="true">${h.sign}</span> ${escapeHtml(r.connection.label)}</span>`;
  // Der Zustand nennt den ersten Befund schon als Wort („! 1 offener Alarm (Info)"): dann folgt die Verbindung statt derselben Zeile noch einmal.
  const issue = r.issue && r.issue.trim().toLowerCase() !== String(h.word).trim().toLowerCase() ? r.issue : "";
  const more = issue || r.connection.label;
  return `<span class="dp-health ${h.st}"><span aria-hidden="true">${h.sign}</span> ${escapeHtml(h.word)}</span>${more ? ` · <span class="dp-contact">${issue ? "" : `<span class="dot ${r.connection.dot}" aria-hidden="true"></span>`}${escapeHtml(more)}</span>` : ""}`;
}

function coDeviceRowHtml(r) {
  const icon = dpIcon(r.rowKind === "agent" ? "agent" : r.rowKind === "rack" ? "rack" : r.kind, 16);
  const sub = [r.type, r.os].filter(Boolean).join(" · ");
  const search = [r.name, r.type, r.os].join(" ").toLowerCase();
  return `<li data-q="${escapeHtml(search)}"><a class="stripe-row ${r.health.st}" href="#/kunden/${r.customerId}/geraete/${escapeHtml(r.dev)}">
    <span class="stripe-row-icon">${icon}</span>
    <span class="stripe-row-main"><span class="stripe-row-name">${escapeHtml(r.name)}</span>
      <span class="stripe-row-sub">${escapeHtml(sub || "ohne Angabe")}</span>
      <span class="stripe-row-sub">${coDeviceStatusHtml(r)}</span></span>
    <span class="stripe-row-counts">${r.alerts ? `<span class="st-text st-warn"><span aria-hidden="true">!</span> ${r.alerts}<span class="sr-only"> offene ${r.alerts === 1 ? "Alarm" : "Alarme"}</span></span>` : ""}</span>
  </a></li>`;
}

function coDevicesCardHtml(rows, customerId) {
  return `<section class="card is-fill">
    <div class="card-head"><h2>Geräte</h2><span class="card-meta"><span id="co-dev-count" role="status">${rows.length} ${rows.length === 1 ? "Ergebnis" : "Ergebnisse"}</span> · <a href="#/kunden/${customerId}/geraete">Tabelle</a></span></div>
    <div class="card-tools"><label class="sr-only" for="co-dev-q">Geräte suchen</label><input id="co-dev-q" type="search" placeholder="Geräte suchen" autocomplete="off"></div>
    <div class="card-scroll">${rows.length
      ? `<ul class="stripe-list" id="co-dev-list">${rows.map(coDeviceRowHtml).join("")}</ul><p class="muted text-sm m-0" id="co-dev-none" hidden>Kein Gerät passt zur Suche.</p>`
      : `<div class="empty-state"><p>Für diesen Kunden ist noch kein Gerät erfasst.</p><a class="btn btn-secondary" href="#/kunden/${customerId}/geraete">Zu den Geräten</a></div>`}</div>
  </section>`;
}

function coWireDeviceSearch() {
  const input = document.getElementById("co-dev-q");
  const list = document.getElementById("co-dev-list");
  if (!input || !list) return;
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    let n = 0;
    for (const li of list.children) {
      const hit = !q || li.dataset.q.includes(q);
      li.hidden = !hit;
      if (hit) n += 1;
    }
    document.getElementById("co-dev-count").textContent = `${n} ${n === 1 ? "Ergebnis" : "Ergebnisse"}`;
    document.getElementById("co-dev-none").hidden = n > 0;
  });
}

// Kunde ohne Agent: kein Betriebszustand, dafür der Weg zum ersten Agenten (Installationspakete in den RMM-Einstellungen).
function coNoAgentsCardHtml(customerId) {
  return `<section class="card"><div class="card-head"><h2>Geräte-Betriebszustand</h2></div>
    <p class="m-0 muted">Keine Geräte mit Agent. Betriebszustand und Gerätegesundheit erscheinen, sobald der erste Agent installiert ist.</p>
    ${can("rmm.enrollment.manage") ? `<p class="mt-3 mb-0"><a class="btn btn-primary btn-sm" href="#/kunden/${customerId}/rmm?abschnitt=installation">Agent installieren</a></p>` : ""}</section>`;
}

// --- Geräte nach Typ ---------------------------------------------------------------------------------

function coTypesCardHtml(deviceTypes, topTags) {
  // Die sieben häufigsten Typen, der Rest in einer Zeile „Weitere" — 20 fast leere Balken sagen
  // „woraus besteht dieser Kunde" schlechter als sieben echte.
  const top = deviceTypes.slice(0, 7);
  const rest = deviceTypes.slice(7).reduce((sum, t) => sum + t.n, 0);
  const rows = rest > 0 ? [...top, { typ: "Weitere", n: rest, rest: true }] : top;
  const max = Math.max(1, ...rows.map((t) => t.n));
  const body = rows.length === 0
    ? `<p class="muted m-0">Noch keine Geräte dokumentiert.</p>`
    : `<div class="bar-list">${rows.map((t) => `<div class="bar-row">
        <span class="bar-label">${t.rest ? "" : `<span class="type-dot" data-type-dot="${escapeHtml(t.typ)}"></span>`}${escapeHtml(t.typ)}</span>
        <span class="bar-track"><span class="bar-fill" data-bar="${Math.round((t.n / max) * 100)}"></span></span>
        <span class="bar-value">${t.n}</span>
      </div>`).join("")}</div>`;
  const tags = topTags.length === 0 ? "" : `<div class="dash-subsection"><h3>Tags</h3>
    <div class="tags">${topTags.map((t) => `<span class="tag">${escapeHtml(t.name)}<span class="chip-count">${t.n}</span></span>`).join("")}</div></div>`;
  return `<section class="card"><div class="card-head"><h2>Geräte nach Typ</h2></div>${body}${tags}</section>`;
}

// Balkenbreite und Typfarbe aus den Daten — als Eigenschaft gesetzt, nicht als style-Attribut im Markup.
function coWireBars(root) {
  root.querySelectorAll("[data-bar]").forEach((el) => el.style.setProperty("width", `${Number(el.dataset.bar) || 0}%`));
  root.querySelectorAll("[data-type-dot]").forEach((el) => el.style.setProperty("background", `var(${deviceTypeColorVar(el.dataset.typeDot)})`));
}

// --- Dokumentation -----------------------------------------------------------------------------------

// Jede Zahl der Karte führt auf eine Liste, die genau so viele Einträge zeigt — oder nennt ihre Einheit (Abnahme Welle 2, N3):
// Geräte = Zeilen der Geräteliste (dokumentiert, nur im Schrank, nur Agent), Erkannte Änderungen = Vorschläge mit der Zahl der
// Geräte, auf die die Liste gefiltert ist, MFA = Konten mit MFA von allen aktiven Konten, „ohne MFA" öffnet genau diese Konten.
// deviceRows: die Zeilen der Geräteliste (coDeviceRows); suggestionDevices: Geräte mit offenen Vorschlägen.
function coDocuCardHtml({ customerId, counts, expiring, deviceRows = null, suggestionDevices = 0 }) {
  const id = customerId;
  const link = (href, text) => `<a href="${href}">${text}</a>`;
  const note = (text) => (text ? ` <span class="muted text-xs">· ${escapeHtml(text)}</span>` : "");
  const rows = [];
  // Geräte: die Zahl der Liste, dazu woraus sie besteht — ein Schrankgerät ohne Doku-Datensatz kommt zum dokumentierten Bestand dazu.
  const kinds = { device: 0, rack: 0, agent: 0 };
  for (const r of deviceRows || []) kinds[r.rowKind] = (kinds[r.rowKind] || 0) + 1;
  const devNotes = deviceRows
    ? [`${kinds.device} dokumentiert`, kinds.rack ? `${kinds.rack} nur im Schrank` : "", kinds.agent ? `${kinds.agent} nur Agent` : "",
      counts.devices_without_location > 0 ? `${counts.devices_without_location} ohne Standort` : ""].filter(Boolean).join(" · ")
    : [counts.devices_without_location > 0 ? `${counts.devices_without_location} ohne Standort` : "", counts.rack_devices ? `${counts.rack_devices} im Schrank` : ""].filter(Boolean).join(" · ");
  rows.push(["Geräte", `${link(`#/kunden/${id}/geraete`, deviceRows ? deviceRows.length : counts.devices)}${note(devNotes)}`]);
  // Offene Vorschläge des Agenten zuerst (Kap. 122): das ist die Zahl, die eine Handlung verlangt. Die Liste ist auf die Geräte
  // mit Vorschlägen gefiltert (?filter=vorschlaege); ein Gerät kann mehrere haben, deshalb nennt der Zusatz beide Zahlen.
  rows.push(["Erkannte Änderungen", counts.pending_suggestions > 0
    ? `${link(suggestionDevices > 0 ? `#/kunden/${id}/geraete?filter=vorschlaege` : `#/kunden/${id}/geraete`, counts.pending_suggestions)}${
      note(suggestionDevices > 0 ? `Vorschläge des Agenten auf ${suggestionDevices} ${suggestionDevices === 1 ? "Gerät" : "Geräten"} prüfen` : "Vorschläge des Agenten prüfen")}`
    : `<span class="muted">keine</span>`]);
  rows.push(["Benutzer", `${link(`#/kunden/${id}/it-doku?tab=users`, counts.users)}${note(counts.users > 0 ? `${counts.linked_users} mit Gerät verknüpft` : "")}`]);
  if (counts.m365_members > 0) {
    // MFA x/y (M365-Import): aktive Mitgliedskonten des verbundenen Tenants. Ohne Entra ID P1 liefert
    // Microsoft keinen Registrierungsbericht — dann steht das als Wort da, nicht als 0.
    const missing = counts.m365_members - counts.m365_mfa - counts.m365_mfa_unknown;
    const allUnknown = counts.m365_mfa_unknown === counts.m365_members;
    const text = allUnknown ? "Status unbekannt (ohne Entra ID P1)" : `${counts.m365_mfa} von ${counts.m365_members} aktiven Konten`;
    const m365 = `#/kunden/${id}/it-doku?tab=m365`;
    // Mit MFA + ohne MFA + unbekannt = alle Konten: nichts bleibt unerklärt. „ohne MFA" führt auf genau diese Konten.
    const unknown = !allUnknown && counts.m365_mfa_unknown > 0 ? ` <span class="muted text-xs">· <span aria-hidden="true">?</span> ${counts.m365_mfa_unknown} unbekannt</span>` : "";
    const state = allUnknown ? "" : (missing > 0
      ? ` <span class="st-text st-crit"><span aria-hidden="true">✕</span> <a href="${m365}&amp;filter=ohne-mfa">${missing} ohne MFA</a></span>` : ` <span class="st-text st-ok"><span aria-hidden="true">✓</span> alle mit MFA</span>`) + unknown;
    rows.push(["MFA (Microsoft 365)", `${link(m365, escapeHtml(text))}${state}`]);
  }
  const expiringSoon = (expiring.licenses || []).filter((l) => l.days_left <= 30).length;
  rows.push(["Lizenzen", `${link(`#/kunden/${id}/it-doku?tab=licenses`, counts.licenses)}${expiringSoon > 0
    ? ` <span class="st-text st-warn"><span aria-hidden="true">!</span> ${expiringSoon} laufen bald ab</span>` : note(counts.licenses > 0 ? "keine laufen bald ab" : "")}`]);
  rows.push(["Schränke", `${link(`#/kunden/${id}/it-doku?tab=racks`, counts.racks)}${note(`${counts.rack_devices} eingebaute Geräte`)}`]);
  // Abläufe (2026-09-21): Assets UND Lizenzen zusammen. Die Zahl ist die ganze Aussage; der Zusatz sagt in
  // Worten, ob etwas schon überfällig ist — nie nur über die Farbe.
  const e = expiring.all || { days: 90, total: 0, assets: [] };
  const overdue = (e.assets || []).filter((a) => a.daysLeft < 0).length;
  const runState = overdue > 0
    ? ` <span class="st-text st-crit"><span aria-hidden="true">✕</span> ${overdue} davon abgelaufen</span>`
    : e.total > 0 ? ` <span class="st-text st-warn"><span aria-hidden="true">!</span> nichts überfällig</span>` : note("nichts in Sicht");
  rows.push([`Abläufe in ${e.days} Tagen`, `${link(`#/fristen?tage=${e.days}&kunde=${id}`, e.total)}${runState}`]);
  return `<section class="card" id="co-docu">
    <div class="card-head"><h2>Dokumentation</h2><span class="card-meta" id="co-docu-level"></span></div>
    <div id="co-completeness"><p class="muted text-sm m-0">Lädt Reifegrad …</p></div>
    <dl class="kv-list">${rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${v}</dd>`).join("")}</dl>
  </section>`;
}

// Doku-Reifegrad mit Prüfliste (Spec §6.2, completeness-ui.js): Zahl, Einordnung in Worten und die
// aufklappbare Liste aller Prüfungen mit ✓/✗, Hinweis und Link auf den Reiter, der die Lücke schließt.
async function coMountCompleteness(customerId, token) {
  const box = document.getElementById("co-completeness");
  if (!box) return;
  let data;
  try {
    data = await loadCompleteness(customerId);
  } catch (err) {
    if (dpRouteMoved(token) || !document.getElementById("co-completeness")) return;
    box.innerHTML = `<p class="muted text-sm m-0">Reifegrad konnte nicht ermittelt werden: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (dpRouteMoved(token) || !document.getElementById("co-completeness")) return;
  const score = Number(data.score) || 0;
  const checks = Array.isArray(data.checks) ? data.checks : [];
  const done = checks.filter((c) => c.ok).length;
  const open = checks.filter((c) => !c.ok);
  const level = completenessLevel(score);
  const meta = document.getElementById("co-docu-level");
  if (meta) meta.innerHTML = `<span class="${level.cls}"><span aria-hidden="true">${escapeHtml(level.sign)}</span> ${escapeHtml(level.word)}</span>`;
  const GAPS_SHOWN = 3;
  const rest = Math.max(0, open.length - GAPS_SHOWN);
  const summaryText = (isOpen) => (isOpen ? "Prüfungen ausblenden"
    : `Alle ${checks.length} Prüfungen anzeigen${rest ? ` (${rest} weitere ${rest === 1 ? "Lücke" : "Lücken"})` : ""}`);
  const item = (c) => {
    const href = c.tab ? (c.tab === "access-credentials" ? `#/kunden/${encodeURIComponent(customerId)}/zugaenge` : `#/kunden/${encodeURIComponent(customerId)}/it-doku?tab=${encodeURIComponent(c.tab)}`) : "";
    const label = escapeHtml(c.label || c.key || "");
    return `<li class="reifegrad-item ${c.ok ? "st-ok" : "is-open"}">
      <span class="reifegrad-mark ${c.ok ? "st-text st-ok" : "st-text st-none"}" aria-hidden="true">${c.ok ? "✓" : "○ offen"}</span>
      <span class="sr-only">${c.ok ? "erfüllt" : "offen"}:</span>
      <span class="reifegrad-text">${href ? `<a href="${href}">${label}</a>` : label}${!c.ok && c.hint ? `<span class="reifegrad-hint muted">${escapeHtml(c.hint)}</span>` : ""}</span>
    </li>`;
  };
  // Drei Lücken stehen offen da (dafür ist die Zahl da, DK-04), die volle Prüfliste dahinter aufklappbar — so bleibt die
  // Karte kurz genug, dass die Kacheln darunter (Geräte, Benutzer, Lizenzen …) ohne Blättern sichtbar sind.
  box.innerHTML = `
    <p class="m-0 text-sm"><b>Doku-Reifegrad ${score}&nbsp;%</b> <span class="muted">· ${done} von ${checks.length} Prüfungen erfüllt${open.length ? ` — ${open.length} ${open.length === 1 ? "Lücke" : "Lücken"}` : ""}</span></p>
    ${open.length ? `<ul class="reifegrad-list">${open.slice(0, GAPS_SHOWN).map(item).join("")}</ul>` : ""}
    <details class="fold is-plain reifegrad-details">
      <summary>${summaryText(false)}</summary>
      <ul class="reifegrad-list">${checks.map(item).join("")}</ul>
      <p class="muted text-sm m-0">Der Reifegrad misst nur, wie gut die Dokumentation gepflegt ist. Was bei der Einrichtung des Kunden fehlt, steht in der Karte „Einrichtung“ im Kundenstamm.</p>
    </details>`;
  // Die Beschriftung sagt, was der nächste Klick tut — nicht, was gerade zu sehen ist.
  const details = box.querySelector(".reifegrad-details");
  const summary = details.querySelector("summary");
  details.addEventListener("toggle", () => { summary.textContent = summaryText(details.open); });
}

// --- Standorte, Lizenzen, Änderungen -----------------------------------------------------------------

function coLocationsCardHtml({ customerId, locations, counts }) {
  const list = locations.length === 0
    ? `<p class="muted m-0">Noch kein Standort angelegt.</p>`
    : `<ul class="loc-list">${locations.map((l) => `<li class="loc-item">
        <div class="loc-main">
          <div class="loc-head">
            <a class="loc-name" href="#/kunden/${customerId}/it-doku?location=${l.id}">${escapeHtml(l.name)}</a>
            ${meState.canWrite ? `<button type="button" class="btn btn-ghost btn-sm loc-import-btn" data-id="${l.id}" data-name="${escapeHtml(l.name)}">Importieren</button>` : ""}
          </div>
          ${l.notes ? `<div class="muted loc-notes">${escapeHtml(l.notes)}</div>` : ""}
          <div class="loc-stats">
            <span>${l.device_count} Geräte</span>
            <span>${l.rack_count} ${l.rack_count === 1 ? "Schrank" : "Schränke"}</span>
            <span>${l.rack_device_count} im Schrank</span>
            <span>${l.wlan_count} ${l.wlan_count === 1 ? "WLAN" : "WLANs"}</span>
            ${l.overview_filled ? "" : `<span class="st-text st-warn"><span aria-hidden="true">!</span> Netzwerk-Übersicht leer</span>`}
          </div>
        </div></li>`).join("")}
      ${counts.devices_without_location > 0 ? `<li class="loc-item loc-item-unassigned"><div class="loc-main">
        <a class="loc-name" href="#/kunden/${customerId}/geraete">Ohne Standort</a>
        <div class="loc-stats"><span>${counts.devices_without_location} Geräte noch keinem Standort zugeordnet</span></div></div></li>` : ""}
    </ul>`;
  return `<section class="card"><div class="card-head"><h2>Standorte</h2><span class="card-meta"><a href="#/kunden/${customerId}/it-doku?tab=racks">Standorte &amp; Schränke</a></span></div>${list}</section>`;
}

function coLicensesCardHtml(customerId, licenses) {
  const body = licenses.length === 0
    ? `<p class="muted m-0">In den nächsten 90 Tagen läuft nichts ab.</p>`
    : `<ul class="dash-list">${licenses.map((l) => `<li>
        <span class="dash-list-main">${escapeHtml(l.produkt || "Lizenz")}${l.installiert_auf ? ` <span class="muted">· ${escapeHtml(l.installiert_auf)}</span>` : ""}</span>
        <span class="dash-list-meta ${l.days_left <= 14 ? "st-text st-crit" : l.days_left <= 30 ? "st-text st-warn" : ""}">${l.days_left < 0 ? `<span aria-hidden="true">✕</span> seit ${Math.abs(l.days_left)} Tagen abgelaufen` : l.days_left === 0 ? `<span aria-hidden="true">!</span> läuft heute ab` : `in ${l.days_left} Tagen`}</span>
      </li>`).join("")}</ul>`;
  return `<section class="card"><div class="card-head"><h2>Ablaufende Lizenzen</h2><span class="card-meta"><a href="#/kunden/${customerId}/it-doku?tab=licenses">Alle</a></span></div>${body}</section>`;
}

// Ein Eintrag des Verlaufs als deutscher Satz (Text vom Server, derselbe wie im Feed der Aktivitäten). Ein Befehl ohne eigenen
// Namen („Befehl angelegt: Befehl") nennt stattdessen sein Ziel und seinen Anlass.
function coRecentText(e) {
  if (!e.title) return `Eintrag „${escapeHtml(e.entity_name)}“ geändert`;
  const generic = /: Befehl$/.test(e.title);
  const title = generic ? e.title.replace(/: Befehl$/, "") : e.title;
  const who = e.entity_name && !title.includes(e.entity_name) ? ` · ${e.entity_name}` : "";
  const why = generic && e.text_detail ? `: ${e.text_detail}` : "";
  return escapeHtml(`${title}${who}${why}`);
}

function coRecentCardHtml(customerId, recent) {
  const body = recent.length === 0
    ? `<p class="muted m-0">Noch nichts protokolliert.</p>`
    : `<ul class="dash-list">${recent.map((e) => `<li>
        <span class="dash-list-main">${coRecentText(e)}</span>
        <span class="dash-list-meta muted">${window.stackFormat.dateTimeSeconds(e.created_at)} · ${escapeHtml(e.actor)}</span>
      </li>`).join("")}</ul>`;
  return `<section class="card"><div class="card-head"><h2>Letzte Änderungen</h2><span class="card-meta"><a href="#/verlauf/${customerId}">Verlauf</a></span></div>${body}</section>`;
}

// --- Seite ---------------------------------------------------------------------------------------------

async function renderCustomerDashboard(customerId) {
  const token = dpRouteToken();
  view.innerHTML = loadingHtml("Lädt Kunden-Überblick …");
  const rmm = can("rmm.view");
  // Alle RMM-Abrufe hängen an rmm.view (die Routen verlangen es): ohne das Recht kein Aufruf, also auch keine 403.
  const [dash, sum, actions, overview, agentsRes, fileList, fleetRes, healthRes] = await Promise.all([
    api(`/api/customers/${customerId}/dashboard`),
    rmm ? rmmFleetSummary(customerId).catch(() => null) : null,
    rmm ? api(`/api/rmm/actions-summary?customerId=${customerId}&days=7`).catch(() => null) : null,
    api(`/api/customers/${customerId}/devices-overview?limit=500`).catch(() => ({ items: [] })),
    rmm ? api(`/api/customers/${customerId}/agents`).catch(() => null) : null,
    api(`/api/customers/${customerId}/device-file-list`).catch(() => null),
    rmm ? api(`/api/rmm/fleet?customer=${customerId}&pageSize=500&flags=1`).catch(() => null) : null,
    // Gesundheitsscore des Kunden (Paket D1, health-score-ui.js); fällt er aus, fehlt nur die Karte.
    rmm ? api(`/api/rmm/health-score/customers/${customerId}`).catch(() => null) : null,
  ]);
  if (dpRouteMoved(token)) return;
  const { customer, locations, counts, deviceTypes, expiringLicenses, expiring, recent, topTags } = dash;
  // Die Kundenseite (#/kunden/:id) ist seit dem Navigations-Umbau selbst die Basis — kein eigenes Ziel dahinter.
  setHeaderPath(customer.name);
  setShellCustomer(customer);

  const rows = window.dokuDeviceTable.sortRows(coDeviceRows({
    devices: overview.items, agents: agentsRes ? agentsRes.items : [], fileItems: fileList ? fileList.items || [] : [],
    fleetItems: fleetRes ? fleetRes.items : [], customerId, rmm,
  }), "zustand");
  const left = coDevicesCardHtml(rows, customerId);
  const types = coTypesCardHtml(deviceTypes, topTags);
  const suggestionDevices = (overview.items || []).filter((d) => (d.pending_suggestions || 0) > 0).length;
  const docu = coDocuCardHtml({ customerId, counts, expiring: { licenses: expiringLicenses, all: expiring }, deviceRows: rows, suggestionDevices });
  const locs = coLocationsCardHtml({ customerId, locations, counts });
  const lics = coLicensesCardHtml(customerId, expiringLicenses);
  const changes = coRecentCardHtml(customerId, recent);
  let mid;
  let right;
  // Ein Kunde ohne Agent hat keinen Betriebszustand: statt einer Mitte voller Nullen das Doku-Layout und der Weg zum ersten Agenten (Review N6).
  const noAgents = Boolean(sum) && sum.agents.total === 0 && sum.agentDevices === 0;
  if (sum && !noAgents) {
    const healthCard = healthRes && window.dokuHealthScore ? window.dokuHealthScore.customerCardHtml(healthRes, { customerId }) : "";
    mid = rmmBucketCardHtml(sum, { scope: "customer", customerId }) + healthCard + rmmProblemCardHtml(sum, { scope: "customer", customerId }) + types;
    right = rmmActionsCardHtml(actions, { scope: "customer", customerId }) + docu + locs + lics + changes;
  } else {
    // Ohne RMM (Recht) oder ohne Agenten: nur der Dokumentationsteil, auf drei Spalten verteilt — keine leere Spalte.
    // Fällt die Auswertung aus (rmm, aber keine Antwort), sagt es die Mitte auf Deutsch; Aktionen bleiben, wenn sie geladen sind.
    const note = !rmm ? "" : noAgents ? coNoAgentsCardHtml(customerId) : rmmSummaryFailedHtml("Betriebszustand und Gerätegesundheit");
    mid = note + docu + types;
    right = (rmm && !sum ? rmmActionsCardHtml(actions, { scope: "customer", customerId }) : "") + locs + lics + changes;
  }
  view.innerHTML = `
    <div class="work-body is-fit">
      <div class="work-cols cols-3">
        <div class="work-col">${left}</div>
        <div class="work-col is-scroll">${mid}</div>
        <div class="work-col is-scroll">${right}</div>
      </div>
    </div>`;
  coWireDeviceSearch();
  coWireBars(view);
  view.querySelectorAll("[data-rmm-refresh]").forEach((b) => b.addEventListener("click", () => { rmmClearSummary(); route(); }));
  coMountCompleteness(customerId, token);
  // Der Import-Einstieg: einmal je Standort — der Standort wird dann im Import vorausgewählt, damit die
  // importierten Geräte gleich dort landen statt ohne Zuordnung. Der kundenweite Import steht im Kopf.
  view.querySelectorAll(".loc-import-btn").forEach((btn) => {
    btn.addEventListener("click", () => openImportStartDialog(customerId, customer.name, { locationId: btn.dataset.id, locationName: btn.dataset.name }));
  });
}
