// Geräteakte (Paket T, Ausbau-Playbook 2026-09-24) — docs/plans/2026-09-24-geraeteakte.md.
//
// Eigene Datei statt eines Blocks in app.js: ein anderer Agent baut zeitgleich an
// Fristen-Erinnerungen in app.js/server.js, diese Datei berührt keins von beidem außer über die
// zwei Routenzeilen in app.js' routeAfterCustomer() und den einen <script>-Tag in index.html.
//
// Lädt als klassisches (nicht-Modul-)Skript nach app.js: `view`, `api`, `escapeHtml`,
// `loadingHtml`, `dispatchRoute`, `setHeaderPath`, `setShellCustomer`, `relativeTimeDe` sind
// globale Bindungen aus app.js und hier direkt nutzbar (die Ladereihenfolge der beiden Dateien
// untereinander ist egal — `routeAfterCustomer` ruft `renderDeviceFile`/`renderDeviceFileList`
// erst beim ersten hashchange auf, wenn beide Skripte längst ausgeführt sind).
"use strict";

// --- Schlüssel ----------------------------------------------------------------------------------
// `g<id>` (general_devices) / `r<id>` (Schrankgerät aus devices) — die nackte id ist über beide
// Tabellen NICHT eindeutig (Spec), deshalb ist der Schlüssel der einzige verlässliche Bezug.
function parseDeviceKey(key) {
  const m = /^([gr])([1-9][0-9]*)$/i.exec(String(key || "").trim());
  if (!m) return null;
  return { source: m[1].toLowerCase() === "g" ? "general" : "rack", id: Number(m[2]), key: `${m[1].toLowerCase()}${m[2]}` };
}

// Status nie nur über Farbe (Bauregel 20/21): Zeichen + Wort, die Punktfarbe ist nur Zusatz.
function stateBadge(kind, label) {
  const dot = kind === "ok" ? "is-ok" : kind === "bad" ? "is-fail" : "is-stale";
  const sign = kind === "ok" ? "✓" : kind === "bad" ? "✕" : "—";
  return `<span class="dot ${dot}" aria-hidden="true"></span>${sign} ${escapeHtml(label)}`;
}

function fmtDateTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "—";
  }
}

// Online-Einstufung eines RMM-Agenten — dieselben Schwellen wie renderDeviceRail/deviceStatus in
// app.js (DEVICE_ONLINE_MINUTES/DEVICE_STALE_HOURS), hier eigenständig gehalten: ein Import aus
// app.js wäre eine stille Kopplung an dessen interne Variablen, die diese Datei laut Auftrag
// gerade vermeiden soll.
function agentOnlineState(lastSeenAt) {
  if (!lastSeenAt) return { kind: "unknown", label: "Noch nie gemeldet" };
  const minutes = (Date.now() - new Date(lastSeenAt).getTime()) / 60000;
  const ago = typeof relativeTimeDe === "function" ? relativeTimeDe(Date.now() - new Date(lastSeenAt).getTime()) : fmtDateTime(lastSeenAt);
  if (minutes <= 10) return { kind: "ok", label: `Online (${ago})` };
  if (minutes <= 24 * 60) return { kind: "stale", label: `Zuletzt ${ago}` };
  return { kind: "bad", label: `Zuletzt ${ago}` };
}

function wireFolds() {
  if (window.stackFold) window.stackFold.wire(view, { storageKey: "doku.folds" });
}

// --- Kopf: Mehr-Menü-Aktionen --------------------------------------------------------------------
// "Fernzugriff": es gibt keinen eigenständigen Knopf, der ohne die Werkzeuge-Reiter-Seite
// aufrufbar wäre (renderRemoteTool in rmm-access-ui.js rendert IN einen dort vorhandenen Bereich)
// — der Menüpunkt verlinkt deshalb auf genau diesen vorhandenen Reiter, statt die Funktion hier
// zu duplizieren (Bauregel: keine App-eigenen Kopien gemeinsamer Bausteine).
function moreMenuHtml(items) {
  const id = "device-file-more-list";
  return `
    <div class="more-menu">
      <button type="button" class="btn btn-secondary" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${id}">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="1.4"></circle><circle cx="12" cy="12" r="1.4"></circle><circle cx="12" cy="19" r="1.4"></circle></svg>
        Mehr
      </button>
      <div class="menu more-menu-list" id="${id}" role="menu" hidden>
        ${items
          // Ein Eintrag ohne auflösbares Ziel (z. B. "Etikett drucken" ohne central_id, oder ein
          // Modul, das links.js gerade nicht kennt) fällt raus, statt als toter Link zu erscheinen.
          .filter((it) => it && (it.href || it.action))
          .map((it) =>
            it.href
              ? `<a class="menu-item" role="menuitem" href="${it.href}"${it.external ? ' target="_blank" rel="noopener"' : ""}>${escapeHtml(it.label)}</a>`
              : `<button type="button" class="menu-item" role="menuitem" data-action="${it.action}">${escapeHtml(it.label)}</button>`
          )
          .join("")}
      </div>
    </div>`;
}

// --- Übersicht: Route ------------------------------------------------------------------------

async function renderDeviceFile(customerId, key) {
  view.innerHTML = loadingHtml("Lädt Geräteakte...");
  const parsed = parseDeviceKey(key);
  const customer = await api(`/api/customers/${customerId}`).then((r) => r.customer).catch(() => null);
  if (!parsed) return renderDeviceFileNotFound(customerId, customer);
  setShellCustomer(customer);

  let detail;
  try {
    detail =
      parsed.source === "general"
        ? await api(`/api/general-devices/${parsed.id}/detail`)
        : await api(`/api/devices/${parsed.id}/detail`);
  } catch {
    return renderDeviceFileNotFound(customerId, customer);
  }

  // Ein verknüpftes Schrankgerät leitet auf die Akte seines general_devices-Datensatzes um (Spec:
  // "r<id> leitet auf g<id> um") — EIN Gerät, eine Akte.
  if (parsed.source === "rack" && detail.linkedGeneralDevice && detail.linkedGeneralDevice.id) {
    window.location.hash = `/kunden/${customerId}/geraet/g${detail.linkedGeneralDevice.id}`;
    return;
  }

  return parsed.source === "general"
    ? renderGeneralDeviceFile(customerId, customer, parsed.key, detail)
    : renderRackDeviceFile(customerId, customer, parsed.key, detail);
}

function renderDeviceFileNotFound(customerId, customer) {
  setHeaderPath(...(customer ? [[customer.name, `#/kunden/${customerId}`]] : []), "Gerät");
  view.innerHTML = `
    <div class="empty-state">
      <h2>Gerät nicht gefunden</h2>
      <p>Dieses Gerät gibt es nicht (mehr), oder der Schlüssel in der Adresse ist ungültig.</p>
      <a class="btn btn-primary" href="#/kunden/${customerId}/geraete-alle">Zur Geräteliste</a>
    </div>`;
}

// --- Karte: general_devices ------------------------------------------------------------------

async function renderGeneralDeviceFile(customerId, customer, key, detail) {
  const d = detail.device;
  const centralId = customer && customer.central_id;
  const ip = (d.ip_adresse || "").trim();
  const agentState = detail.agent ? agentOnlineState(detail.agent.last_seen_at || detail.agent.last_heartbeat_at) : null;

  setHeaderPath([customer ? customer.name : "Kunde", `#/kunden/${customerId}`], ["Geräte", `#/kunden/${customerId}/geraete-alle`], d.name);
  setShellCustomer(customer);

  const ticketHref = centralId
    ? `${moduleUrlDF("tickets", "/#/new", { customer: centralId, title: `Gerät: ${d.name}`, source: "doku-geraeteakte" })}`
    : null;

  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}">${escapeHtml(customer ? customer.name : "Kunde")}</a> / <a href="#/kunden/${customerId}/geraete-alle">Geräte</a></div>
        <h1>${escapeHtml(d.name)}</h1>
        <p>${[d.geraetetyp, d.location_name, ip].filter(Boolean).map(escapeHtml).join(" · ")}${agentState ? ` · ${stateBadge(agentState.kind, agentState.label)}` : " · " + stateBadge("unknown", "Kein Agent")}</p>
      </div>
      <div class="cluster">
        ${ticketHref ? `<a class="btn btn-primary" href="${ticketHref}">Ticket anlegen</a>` : ""}
        ${moreMenuHtml([
          { label: "Etikett drucken", href: centralId ? `${moduleUrlDF("labels", "", { doku: centralId, devices: d.id })}` : null },
          // lookup hat (Stand Paket T) keine eigene Deep-Link-Konvention zum Vorbelegen eines
          // Ziels — der Menüpunkt öffnet die App, die IP muss dort von Hand eingetragen werden.
          ip ? { label: "In lookup prüfen", href: moduleUrlDF("lookup", "", {}) } : null,
          ip ? { label: "In status überwachen", action: "monitor" } : null,
          detail.agent ? { label: "Im RMM öffnen", href: `#/kunden/${customerId}/geraete/${d.id}?tab=werkzeuge` } : null,
          { label: "Bearbeiten", href: `#/kunden/${customerId}/geraete/${d.id}` },
        ])}
      </div>
    </div>

    <div class="device-file-grid">
      <section class="card" data-fold="stammdaten">
        <h2>Stammdaten</h2>
        <dl class="def-list">
          ${defRow("Typ", d.geraetetyp)}
          ${defRow("Standort", d.location_name)}
          ${defRow("IP-Adresse", d.ip_adresse)}
          ${defRow("MAC-Adresse", d.mac_adresse)}
          ${defRow("Betriebssystem", d.os)}
          ${defRow("Seriennummer", d.serial)}
          ${defRow("Notizen", d.bemerkungen)}
          ${defRow("Zuletzt gemeldet", d.last_seen_at ? `${fmtDateTime(d.last_seen_at)} (${escapeHtml(d.last_source || "")})` : null)}
        </dl>
      </section>

      ${detail.agent ? renderRmmCard(customerId, d, detail) : ""}

      <section class="card" data-fold="tickets"><h2>Tickets</h2><div id="device-file-tickets">${loadingTextHtml("Lädt Tickets...")}</div></section>

      <section class="card" data-fold="ueberwachung"><h2>Überwachung</h2><div id="device-file-monitors">${loadingTextHtml("Lädt Überwachung...")}</div></section>

      ${renderDocumentsCard(detail.documents)}
      ${renderAuditCard(detail.audit)}
    </div>
  `;
  wireFolds();
  wireMoreMenuActions(customerId, key, { host: ip, deviceName: d.name, centralId });
  loadTicketsCard(customerId, key);
  loadMonitorsCard(customerId, [ip, d.name].filter(Boolean));
}

function renderRmmCard(customerId, d, detail) {
  const a = detail.agent;
  const m = detail.metrics;
  const softwareHref = `#/kunden/${customerId}/geraete/${d.id}?tab=werkzeuge`;
  const patches = Array.isArray(detail.suggestions) ? detail.suggestions.length : 0;
  const openAlerts = (detail.alerts || []).filter((al) => al.status === "open" || al.status === "acknowledged");
  return `
    <section class="card" data-fold="rmm">
      <h2>RMM</h2>
      <dl class="def-list">
        ${defRow("Betriebssystem", d.os)}
        ${defRow("Letzter Kontakt", a.last_seen_at ? fmtDateTime(a.last_seen_at) : null)}
        ${m ? defRow("CPU", m.cpu_percent != null ? `${m.cpu_percent}%` : null) : ""}
        ${m ? defRow("RAM", m.ram_percent != null ? `${m.ram_percent}%` : null) : ""}
        ${defRow("Offene Änderungsvorschläge", String(patches))}
        ${defRow("Software", `<a href="${softwareHref}">Softwareansicht öffnen</a>`, true)}
      </dl>
      ${
        openAlerts.length
          ? `<p><strong>Aktive Alarme:</strong></p><ul class="plain-list">${openAlerts
              .map((al) => `<li>${stateBadge("bad", al.title || "Alarm")}</li>`)
              .join("")}</ul>`
          : `<p class="muted">Keine aktiven Alarme.</p>`
      }
    </section>`;
}

function renderDocumentsCard(documents) {
  const items = Array.isArray(documents) ? documents : [];
  return `
    <section class="card" data-fold="dokumente">
      <h2>Dokumente &amp; Anhänge</h2>
      ${
        items.length
          ? `<ul class="plain-list">${items
              .map((doc) => `<li><a href="#/kunden/${doc.customer_id}/dokumente/${doc.slug || doc.id}">${escapeHtml(doc.title)}</a></li>`)
              .join("")}</ul>`
          : `<p class="muted">Keine verknüpften Dokumente.</p>`
      }
    </section>`;
}

function renderAuditCard(audit) {
  const items = (Array.isArray(audit) ? audit : []).slice(0, 20);
  return `
    <section class="card" data-fold="verlauf" data-fold-default="closed">
      <h2>Verlauf</h2>
      ${
        items.length
          ? `<ul class="plain-list">${items
              .map((a) => `<li><span class="muted">${fmtDateTime(a.created_at)}</span> — ${escapeHtml(a.detail || a.action)}${a.actor ? ` <span class="muted">(${escapeHtml(a.actor)})</span>` : ""}</li>`)
              .join("")}</ul>`
          : `<p class="muted">Kein Verlauf.</p>`
      }
    </section>`;
}

function defRow(label, value, html) {
  if (value == null || value === "") return "";
  return `<div class="def-row"><dt>${escapeHtml(label)}</dt><dd>${html ? value : escapeHtml(String(value))}</dd></div>`;
}

// --- Karte: Schrankgerät (devices) -------------------------------------------------------------

async function renderRackDeviceFile(customerId, customer, key, detail) {
  const d = detail.device;
  setHeaderPath([customer ? customer.name : "Kunde", `#/kunden/${customerId}`], ["Geräte", `#/kunden/${customerId}/geraete-alle`], d.name);

  const centralId = customer && customer.central_id;
  const ticketHref = centralId
    ? moduleUrlDF("tickets", "/#/new", { customer: centralId, title: `Gerät: ${d.name}`, source: "doku-geraeteakte" })
    : null;

  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}">${escapeHtml(customer ? customer.name : "Kunde")}</a> / <a href="#/kunden/${customerId}/geraete-alle">Geräte</a></div>
        <h1>${escapeHtml(d.name)}</h1>
        <p>${[d.type, d.rack_name].filter(Boolean).map(escapeHtml).join(" · ")} · ${stateBadge("unknown", "Kein RMM-Agent")}</p>
      </div>
      <div class="cluster">
        ${ticketHref ? `<a class="btn btn-primary" href="${ticketHref}">Ticket anlegen</a>` : ""}
        ${moreMenuHtml([
          { label: "Im Schrank ansehen", href: `#/schrank/${d.rack_id}` },
          { label: "Etikett drucken", href: `#/kunden/${customerId}/it-doku?tab=racks` },
          { label: "Bearbeiten", href: `#/schrank/${d.rack_id}` },
        ])}
      </div>
    </div>

    <div class="device-file-grid">
      <section class="card" data-fold="stammdaten">
        <h2>Stammdaten</h2>
        <dl class="def-list">
          ${defRow("Typ", d.type)}
          ${defRow("Schrank", `<a href="#/schrank/${d.rack_id}">${escapeHtml(d.rack_name)}</a>`, true)}
          ${defRow("Position", `HE ${d.position_u}–${d.position_u + d.height_u - 1} von ${d.rack_height_u}`)}
          ${defRow("Ports", `${d.port_count} RJ45${d.sfp_port_count ? ` + ${d.sfp_port_count} SFP` : ""} — Belegung/Verkabelung im Schrank`)}
          ${defRow("Stromquelle", d.power_source)}
          ${defRow("Anleitung", d.know_url ? `<a href="${escapeHtml(d.know_url)}" target="_blank" rel="noopener">Öffnen</a>` : null, true)}
        </dl>
        <p class="muted">Mit einem Gerät aus der Geräteliste verknüpfen: über „Bearbeiten“ im Schrank
           lässt sich dieses Schrankgerät mit einem general_devices-Eintrag zusammenführen
           (<code>PATCH /api/devices/${d.id}/inventory</code>) — danach zeigt diese Adresse auf
           dessen Akte.</p>
      </section>
      ${renderDocumentsCard(detail.documents)}
      ${renderAuditCard(detail.audit)}
    </div>
  `;
  wireFolds();
}

// --- Fan-out-Karten: Tickets / Überwachung --------------------------------------------------

async function loadTicketsCard(customerId, key) {
  const el = document.getElementById("device-file-tickets");
  if (!el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/tickets`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const open = data.open || [];
  const closed = data.closed || [];
  if (open.length === 0 && closed.length === 0) {
    el.innerHTML = `<p class="muted">Keine Tickets zu diesem Gerät.</p>`;
    return;
  }
  const row = (t) => `<li><a href="${t.url}">${escapeHtml(t.label)}</a> ${escapeHtml(t.title)} <span class="muted">— ${escapeHtml(t.statusWord)}</span></li>`;
  el.innerHTML = `
    ${open.length ? `<p><strong>Offen</strong></p><ul class="plain-list">${open.map(row).join("")}</ul>` : `<p class="muted">Keine offenen Tickets.</p>`}
    ${closed.length ? `<p><strong>Zuletzt erledigt</strong></p><ul class="plain-list">${closed.map(row).join("")}</ul>` : ""}
  `;
}

async function loadMonitorsCard(customerId, targets) {
  const el = document.getElementById("device-file-monitors");
  if (!el) return;
  if (targets.length === 0) {
    el.innerHTML = `<p class="muted">Kein Ziel (keine IP hinterlegt).</p>`;
    return;
  }
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file-monitors?targets=${encodeURIComponent(targets.join(","))}`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const items = data.items || [];
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Kein Monitor auf dieses Gerät.</p>`;
    return;
  }
  el.innerHTML = `<ul class="plain-list">${items
    .map((m) => `<li><a href="${m.url}">${escapeHtml(m.name)}</a> ${stateBadge(m.state === "up" ? "ok" : m.state === "down" ? "bad" : "unknown", m.state)}</li>`)
    .join("")}</ul>`;
}

// --- Mehr-Menü: "In status überwachen" ----------------------------------------------------------

function wireMoreMenuActions(customerId, key, { host, deviceName, centralId }) {
  const btn = view.querySelector('[data-action="monitor"]');
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (!host) {
      if (window.stackDialog) window.stackDialog.warn("Dieses Gerät hat keine IP hinterlegt.");
      return;
    }
    btn.disabled = true;
    try {
      const r = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/monitor`, {
        method: "POST",
        body: JSON.stringify({ host, deviceName }),
      });
      if (window.stackDialog) window.stackDialog.notice(r.existing ? "Es gibt schon einen Monitor auf dieses Ziel." : "Monitor angelegt.");
      loadMonitorsCard(customerId, [host, deviceName].filter(Boolean));
    } catch (err) {
      if (window.stackDialog) window.stackDialog.error(err.message || "Monitor konnte nicht angelegt werden.");
    } finally {
      btn.disabled = false;
    }
  });
}

// Deep-Link in eine andere App, im selben Stil wie tickets' moduleUrl() — eigene, kleine Kopie
// statt eines Imports (diese Apps teilen kein gemeinsames Modul dafür), Bauregel 1 (kein
// Hostname im Code) bleibt gewahrt: der Host kommt immer aus window.stack.url().
function moduleUrlDF(slug, path, params) {
  if (!(window.stack && window.stack.url)) return null;
  const base = window.stack.url(slug);
  if (!base) return null;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v) q.set(k, String(v));
  const qs = q.toString();
  return `${base}${path || ""}${qs ? (String(path || "").includes("?") ? "&" : "?") + qs : ""}`;
}

// --- Kombinierte Geräteliste eines Kunden ------------------------------------------------------

let deviceFileListState = { customerId: null, items: [], type: "", location: "", onlyProblems: false };

async function renderDeviceFileList(customerId) {
  view.innerHTML = loadingHtml("Lädt Geräte...");
  const [{ customer }, { items }] = await Promise.all([
    api(`/api/customers/${customerId}`),
    api(`/api/customers/${customerId}/device-file-list`),
  ]);
  setShellCustomer(customer);
  deviceFileListState = { customerId, items, type: "", location: "", onlyProblems: false };
  setHeaderPath([customer.name, `#/kunden/${customerId}`], "Geräte");

  const types = [...new Set(items.map((i) => i.kind).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const locations = [...new Set(items.map((i) => i.location).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));

  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}">${escapeHtml(customer.name)}</a></div>
        <h1>Geräte</h1>
        <p>Schrank- und sonstige Geräte in einer Liste.</p>
      </div>
    </div>
    <div class="toolbar">
      <select id="dfl-type" aria-label="Typ">
        <option value="">Alle Typen</option>
        ${types.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("")}
      </select>
      <select id="dfl-location" aria-label="Standort">
        <option value="">Alle Standorte</option>
        ${locations.map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join("")}
      </select>
      <label class="check"><input type="checkbox" id="dfl-problems"> Nur mit Problemen</label>
    </div>
    <div class="table-scroll">
      <table class="data-table" id="dfl-table">
        <thead><tr><th>Name</th><th>Typ</th><th>Standort</th><th>IP</th><th>Online</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
  `;
  const rerender = () => renderDeviceFileListTable(customerId);
  document.getElementById("dfl-type").addEventListener("change", (e) => { deviceFileListState.type = e.target.value; rerender(); });
  document.getElementById("dfl-location").addEventListener("change", (e) => { deviceFileListState.location = e.target.value; rerender(); });
  document.getElementById("dfl-problems").addEventListener("change", (e) => { deviceFileListState.onlyProblems = e.target.checked; rerender(); });
  rerender();
}

function renderDeviceFileListTable() {
  const tbody = document.querySelector("#dfl-table tbody");
  if (!tbody) return;
  const s = deviceFileListState;
  const rows = s.items.filter((i) => {
    if (s.type && i.kind !== s.type) return false;
    if (s.location && i.location !== s.location) return false;
    if (s.onlyProblems && !(i.openAlerts > 0 || (i.hasAgent && agentOnlineState(i.lastSeenAt).kind !== "ok"))) return false;
    return true;
  });
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">Kein Treffer.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .map((i) => {
      const online = i.hasAgent ? agentOnlineState(i.lastSeenAt) : null;
      return `<tr>
        <td data-label="Name"><a href="#/kunden/${s.customerId}/geraet/${i.key}">${escapeHtml(i.name)}</a>${i.openAlerts ? ` <span class="badge">${i.openAlerts} Alarm${i.openAlerts === 1 ? "" : "e"}</span>` : ""}</td>
        <td data-label="Typ">${escapeHtml(i.kind || "—")}</td>
        <td data-label="Standort">${escapeHtml(i.location || "—")}</td>
        <td data-label="IP">${escapeHtml(i.ip || "—")}</td>
        <td data-label="Online">${online ? stateBadge(online.kind, online.label) : stateBadge("unknown", "Kein Agent")}</td>
      </tr>`;
    })
    .join("");
}
