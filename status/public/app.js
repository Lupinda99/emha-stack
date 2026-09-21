const view = document.getElementById("view");
let me = { name: "", email: "", isAdmin: false };

// Eine einzige, von Anfang an vorhandene Live-Region fuer Fehlermeldungen: Screenreader lesen
// Textaenderungen darin vor, egal in welchem Dialog oder Bereich der sichtbare Fehlertext steht.
// Sichtbar bleibt der Fehler weiterhin an Ort und Stelle; hier wird er nur zusaetzlich angesagt.
const liveRegion = document.createElement("div");
liveRegion.id = "live-errors";
liveRegion.className = "sr-only";
liveRegion.setAttribute("aria-live", "polite");
liveRegion.setAttribute("aria-atomic", "true");
document.body.appendChild(liveRegion);
function announceError(message) {
  // Erst leeren, damit auch dieselbe Meldung ein zweites Mal angesagt wird.
  liveRegion.textContent = "";
  setTimeout(() => { liveRegion.textContent = `Fehler: ${message}`; }, 50);
}
let customersCache = [];

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Die Formularfelder setzen Fremddaten aber in `value="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDate(ts) {
  return ts ? new Date(ts).toLocaleString("de-DE") : "—";
}
function fmtPct(v) {
  return v == null ? "—" : v.toFixed(1) + " %";
}

async function api(path, opts) {
  const res = await fetch(path, {
    method: opts?.method || "GET",
    headers: opts?.body ? { "content-type": "application/json" } : undefined,
    body: opts?.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
  return data;
}

const EYE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';

// Masked-by-default field with reveal + copy — standing pattern for anything secret-shaped
// (heartbeat URLs, webhook URLs) across the stack, same markup/behavior as doku's password fields.
function maskedFieldHtml(id, value) {
  return `<div class="input-with-actions">
    <input id="${id}" type="password" class="mono" readonly value="${escapeHtml(value || "")}">
    <button type="button" class="btn-icon reveal-btn" data-target="${id}" title="Anzeigen">${EYE_ICON}</button>
    <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren">${COPY_ICON}</button>
  </div>`;
}
function wireMaskedFields(scopeEl) {
  scopeEl.querySelectorAll(".reveal-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.target);
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      btn.classList.toggle("active", !showing);
      btn.title = showing ? "Anzeigen" : "Verbergen";
    });
  });
  scopeEl.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const input = document.getElementById(btn.dataset.target);
      try {
        await navigator.clipboard.writeText(input.value || "");
        btn.innerHTML = CHECK_ICON;
        setTimeout(() => (btn.innerHTML = COPY_ICON), 1200);
      } catch {
        btn.title = "Kopieren fehlgeschlagen";
      }
    });
  });
}

const STATE_LABELS = { up: "Betriebsbereit", down: "Gestört", flapping: "Instabil", unknown: "Unbekannt", paused: "Pausiert" };
const STATE_BADGE = { up: "badge-ok", down: "badge-danger", flapping: "badge-warn", unknown: "", paused: "" };
function stateBadge(state) {
  return `<span class="badge ${STATE_BADGE[state] || ""}">${STATE_LABELS[state] || state}</span>`;
}

const KIND_LABELS = {
  internal: "Stack-Dienst",
  http: "HTTP(S)",
  tcp: "TCP-Port",
  ping: "Ping",
  dns: "DNS",
  tls: "TLS-Zertifikat",
  blacklist: "Blacklist (DNSBL)",
  domain: "Domain-Ablauf",
  emailsec: "E-Mail-Sicherheit",
  dnsdrift: "DNS-Änderung",
  smtp: "Mailserver (SMTP)",
  heartbeat: "Heartbeat",
};
// Reihenfolge im Typ-Auswahlfeld: erst die Erreichbarkeitsprüfungen, dann die Domain-/Mail-Themen.
const SELECTABLE_KINDS = ["http", "tcp", "ping", "dns", "tls", "blacklist", "domain", "emailsec", "dnsdrift", "smtp"];
const DRIFT_TYPES = ["A", "AAAA", "MX", "NS", "CNAME", "TXT", "SPF", "DMARC", "CAA"];
const DEFAULT_DRIFT_TYPES = ["A", "MX", "NS", "SPF", "DMARC"];

// Grenzen und Standardwerte je Art kommen vom Server (lib/kinds.js) — hier nur ein Fallback, damit
// das Formular auch dann benutzbar bleibt, wenn /api/kinds einmal nicht antwortet.
let kindIntervals = {};
function intervalBounds(kind) {
  return kindIntervals[kind] || { min: 60, max: 3600, default: 300 };
}
async function loadKindIntervals() {
  if (Object.keys(kindIntervals).length > 0) return kindIntervals;
  try {
    const data = await api("/api/kinds");
    kindIntervals = data.intervals || {};
  } catch {
    kindIntervals = {};
  }
  return kindIntervals;
}
// Minuten, weil das Intervallfeld in Minuten rechnet.
function fmtMinutes(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 Minute" : `${minutes} Minuten`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return hours === 1 ? "1 Stunde" : `${String(hours).replace(".", ",")} Stunden`;
}

async function loadCustomers() {
  const data = await api("/api/customers");
  customersCache = data.customers;
  return customersCache;
}
// Kunden kommen jetzt aus dem zentralen Kundenstamm (Cache in der lokalen customers-Tabelle) —
// Nummer vor dem Namen in jeder Liste, wie im Kundenstamm selbst.
function customerLabel(c) {
  return `${c.number ? c.number + " – " : ""}${c.name}`;
}
function customerName(id) {
  const c = customersCache.find((c) => c.id === id);
  if (!c) return null;
  return customerLabel(c) + (c.active ? "" : " (im Papierkorb)");
}
// Inaktive Kunden bleiben an bestehenden Datensätzen sichtbar (customerName oben), aber in jedem
// Auswahlfeld ausgeblendet — ein neuer Monitor/Wartungsfenster/etc. soll keinem deaktivierten
// Kunden mehr zugeordnet werden können.
function customerOptionsHtml(selected) {
  return (
    `<option value="">— kein Kunde —</option>` +
    customersCache
      .filter((c) => c.active)
      .map((c) => `<option value="${c.id}" ${selected === c.id ? "selected" : ""}>${escapeHtml(customerLabel(c))}</option>`)
      .join("")
  );
}
// Link in den Kundenstamm — nur wenn der Kunde dort schon übernommen wurde (central_id gesetzt).
function customersAppLink(centralId) {
  if (!centralId || !(window.stack && window.stack.url)) return "";
  return `${window.stack.url("customers")}/#/kunden/${centralId}`;
}

// --- Sparkline (inline SVG, no chart library) -------------------------------------------------
function sparklineSvg(points, width = 240, height = 40) {
  if (!points || points.length < 2) return `<span class="muted">Noch keine Daten</span>`;
  const step = width / (points.length - 1);
  const coords = points.map((p, i) => {
    const x = i * step;
    const y = p.up ? height - 8 : 8;
    return `${x.toFixed(1)},${y}`;
  });
  const path = "M " + coords.join(" L ");
  const dots = points
    .map((p, i) => {
      const x = i * step;
      const y = p.up ? height - 8 : 8;
      return p.up ? "" : `<circle cx="${x.toFixed(1)}" cy="${y}" r="2" fill="var(--danger)"></circle>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Verlauf der letzten Prüfungen">
    <path d="${path}" fill="none" stroke="var(--accent-solid)" stroke-width="1.5" stroke-linejoin="round"></path>${dots}
  </svg>`;
}

// --- Tabs ---------------------------------------------------------------------------------------
const TABS = ["overview", "monitors", "heartbeats", "alerts", "maintenance", "public", "reports"];
let activeTab = "overview";

// The top-level tab bar lives in index.html and is wired once at boot (unlike each render()'s
// tab bars further down, which rebuild their own markup from scratch every time and so get fresh
// aria-selected/active state for free). wireTablist only adds keyboard/click behavior — it never
// touches aria-selected, the .active class or tabIndex itself (see shared/tablist.js) — so a
// static bar like this one has to update those by hand on every activation, or the underline
// would freeze on whichever tab was current at page load.
function wireTabs() {
  const tablist = document.querySelector('[role="tablist"]');
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
  function syncTabAttrs() {
    tabs.forEach((btn) => {
      const selected = btn.dataset.tab === activeTab;
      btn.setAttribute("aria-selected", String(selected));
      btn.classList.toggle("active", selected);
      btn.tabIndex = selected ? 0 : -1;
    });
  }
  syncTabAttrs();
  wireTablist(tablist, (tab) => {
    activeTab = tab.dataset.tab;
    syncTabAttrs();
    render();
    document.getElementById(tab.id)?.focus();
  });
}

async function render() {
  view.innerHTML = `<div class="stack"><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  try {
    if (activeTab === "overview") await renderOverview();
    else if (activeTab === "monitors") await renderMonitors();
    else if (activeTab === "heartbeats") await renderHeartbeats();
    else if (activeTab === "alerts") await renderAlerts();
    else if (activeTab === "maintenance") await renderMaintenance();
    else if (activeTab === "public") await renderPublicPages();
    else if (activeTab === "reports") await renderReports();
  } catch (err) {
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    announceError(`Ansicht konnte nicht geladen werden: ${err.message}`);
  }
}

// --- Übersicht -----------------------------------------------------------------------------------
async function renderOverview() {
  const [monData, extra, incidents] = await Promise.all([api("/api/monitors?locked=true"), api("/api/stack-extra"), api("/api/incidents/manual")]);
  const internal = monData.monitors.filter((m) => m.kind === "internal");
  const certs = monData.monitors.filter((m) => m.kind === "tls");
  const backup = monData.monitors.find((m) => m.kind === "heartbeat");
  const openIncidents = incidents.incidents.filter((i) => i.status !== "resolved");

  const disk = extra.disk;
  const diskHtml = disk
    ? `<div class="fact"><span>Festplatte (Host)</span><span class="${disk.usedPercent >= 90 ? "status-fail" : disk.usedPercent >= 75 ? "status-warn" : ""}">${disk.usedPercent.toFixed(1)}% belegt (${(disk.usedBytes / 1e9).toFixed(0)} / ${(disk.totalBytes / 1e9).toFixed(0)} GB)</span></div>`
    : `<p class="muted">Festplattenbelegung nicht verfügbar (kein Host-Mount konfiguriert).</p>`;

  view.innerHTML = `
    ${openIncidents.length > 0 ? `<div class="callout callout-danger" style="margin-bottom:var(--space-4);"><strong>${openIncidents.length} offene Störung(en)</strong> — siehe Reiter „Wartung &amp; Störungen“.</div>` : ""}
    <section class="card">
      <h2>Stack-Dienste</h2>
      <ul class="status-grid" aria-busy="false">
        ${internal
          .map(
            (m) => `<li class="status-tile ${m.state.state === "up" ? "status-up" : "status-down"}">
          <span class="dot ${m.state.state === "up" ? "is-ok" : "is-fail"}" aria-hidden="true"></span>
          <span class="status-name">${escapeHtml(m.name)}</span>
          <span class="status-state">${STATE_LABELS[m.state.state] || m.state.state}</span>
          <span class="status-detail">${escapeHtml(m.state.lastDetail || "")}</span>
        </li>`
          )
          .join("")}
      </ul>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <h2>Zertifikate</h2>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Host</th><th>Zustand</th><th>Gültig bis</th></tr></thead>
        <tbody>
          ${certs
            .map((m) => {
              const days = m.state.lastMeta?.daysRemaining;
              const warn = m.state.lastMeta?.warn;
              return `<tr><td>${escapeHtml(m.name.replace("Zertifikat ", ""))}</td><td>${warn ? `<span class="badge badge-warn">Läuft bald ab</span>` : stateBadge(m.state.state)}</td><td>${escapeHtml(m.state.lastDetail || "—")}</td></tr>`;
            })
            .join("")}
        </tbody>
      </table></div>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <h2>Backup &amp; Speicher</h2>
      <div class="facts">
        ${backup ? `<div class="fact"><span>Tägliches Backup</span><span>${stateBadge(backup.state.state)} <span class="muted">${escapeHtml(backup.state.lastDetail || "noch kein Signal")}</span></span></div>` : ""}
        ${diskHtml}
      </div>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <h2>Verfügbarkeit (7 Tage)</h2>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Dienst</th><th class="num">24 h</th><th class="num">7 d</th><th class="num">30 d</th></tr></thead>
        <tbody>${internal.map((m) => `<tr><td>${escapeHtml(m.name)}</td><td class="num">${fmtPct(m.availability.h24)}</td><td class="num">${fmtPct(m.availability.d7)}</td><td class="num">${fmtPct(m.availability.d30)}</td></tr>`).join("")}</tbody>
      </table></div>
    </section>
  `;
}

// --- Monitore -------------------------------------------------------------------------------------
let monitorsFilter = { customerId: "" };

async function renderMonitors() {
  await loadCustomers();
  await loadKindIntervals();
  const data = await api("/api/monitors?locked=false");
  const monitors = data.monitors.filter((m) => m.kind !== "heartbeat");
  const filtered = monitorsFilter.customerId ? monitors.filter((m) => String(m.customerId) === monitorsFilter.customerId) : monitors;

  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-4);">
      <select id="filter-customer" style="max-width:220px;">
        <option value="">Alle Kunden</option>
        ${customersCache
          .filter((c) => c.active)
          .map((c) => `<option value="${c.id}" ${monitorsFilter.customerId === String(c.id) ? "selected" : ""}>${escapeHtml(customerLabel(c))}</option>`)
          .join("")}
      </select>
      <span class="spacer"></span>
      ${me.isAdmin ? `<button class="btn btn-ghost" id="manage-customers-btn">Kunden verwalten</button><button class="btn btn-primary" id="add-monitor-btn">+ Monitor</button>` : ""}
    </div>
    <div id="monitors-body"></div>
  `;
  document.getElementById("filter-customer").addEventListener("change", (e) => {
    monitorsFilter.customerId = e.target.value;
    renderMonitors();
  });
  if (me.isAdmin) {
    document.getElementById("add-monitor-btn").addEventListener("click", () => openMonitorDialog(null));
    document.getElementById("manage-customers-btn").addEventListener("click", () => openCustomersDialog());
  }

  const body = document.getElementById("monitors-body");
  if (filtered.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Keine Monitore</h2><p>Noch kein externer Monitor angelegt.</p></div>`;
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <thead><tr><th>Name</th><th>Kunde</th><th>Typ</th><th>Zustand</th><th class="num">24 h</th><th class="num">7 d</th><th class="num">30 d</th><th class="num">90 d</th><th>Letzte Prüfung</th><th></th></tr></thead>
    <tbody>${filtered
      .map(
        (m) => `<tr data-id="${m.id}" class="monitor-row" style="cursor:pointer;">
      <td>${escapeHtml(m.name)}${m.active ? "" : ` <span class="badge">Pausiert</span>`}</td>
      <td>${escapeHtml(customerName(m.customerId) || "—")}</td>
      <td>${KIND_LABELS[m.kind] || m.kind}</td>
      <td>${stateBadge(m.state.state)}${m.state.lastMeta?.warn ? ` <span class="badge badge-warn">Warnung</span>` : ""}</td>
      <td class="num">${fmtPct(m.availability.h24)}</td>
      <td class="num">${fmtPct(m.availability.d7)}</td>
      <td class="num">${fmtPct(m.availability.d30)}</td>
      <td class="num">${fmtPct(m.availability.d90)}</td>
      <td class="mono">${fmtDate(m.state.lastCheckAt)}</td>
      <td></td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".monitor-row").forEach((row) => row.addEventListener("click", () => openMonitorDetail(Number(row.dataset.id))));
}

// Every dialog form in this file builds its fields with this helper — shared/tokens.css's .field
// (display:flex column) is what actually stacks a label above its control and gives the control
// full width; a bare <label> next to an <input> with neither wrapped just flows inline. Learned
// this live: the first version of every dialog here rendered as a jumbled single-line mess.
function field(labelHtml, controlHtml) {
  return `<div class="field">${labelHtml}${controlHtml}</div>`;
}

function monitorFormFields(kind, m) {
  const cfg = m?.config || {};
  if (kind === "http") {
    return (
      field(`<label for="mf-target">URL</label>`, `<input id="mf-target" type="url" required placeholder="https://kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label for="mf-method">Methode</label>`,
        `<select id="mf-method"><option ${cfg.method !== "POST" && cfg.method !== "HEAD" ? "selected" : ""}>GET</option><option ${cfg.method === "POST" ? "selected" : ""}>POST</option><option ${cfg.method === "HEAD" ? "selected" : ""}>HEAD</option></select>`
      ) +
      field(`<label for="mf-keyword">Schlüsselwort im Inhalt (optional)</label>`, `<input id="mf-keyword" value="${escapeHtml(cfg.keyword || "")}">`) +
      field(`<label for="mf-basic-user">Basic-Auth Benutzer (optional)</label>`, `<input id="mf-basic-user" value="${escapeHtml(cfg.basicAuthUser || "")}">`) +
      field(`<label for="mf-basic-pass">Basic-Auth Passwort (optional)</label>`, `<input id="mf-basic-pass" type="password" value="${escapeHtml(cfg.basicAuthPass || "")}">`) +
      field(`<label for="mf-latency">Max. Antwortzeit in ms (optional)</label>`, `<input id="mf-latency" type="number" min="0" value="${cfg.maxLatencyMs || ""}">`)
    );
  }
  if (kind === "tcp") {
    return field(`<label for="mf-target">Ziel (host:port)</label>`, `<input id="mf-target" required placeholder="mail.kunde.de:993" value="${escapeHtml(m?.target || "")}">`);
  }
  if (kind === "ping") {
    return field(`<label for="mf-target">Host oder IP</label>`, `<input id="mf-target" required placeholder="router.kunde.de" value="${escapeHtml(m?.target || "")}">`);
  }
  if (kind === "dns") {
    return (
      field(`<label for="mf-target">Hostname</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label for="mf-dnstype">Eintragstyp</label>`,
        `<select id="mf-dnstype">${["A", "AAAA", "MX", "TXT", "NS", "CNAME"].map((t) => `<option ${cfg.dnsType === t ? "selected" : ""}>${t}</option>`).join("")}</select>`
      ) +
      field(`<label for="mf-dnsexpected">Erwarteter Wert enthält (optional)</label>`, `<input id="mf-dnsexpected" value="${escapeHtml(cfg.dnsExpected || "")}">`)
    );
  }
  if (kind === "tls") {
    return (
      field(`<label for="mf-target">Host[:Port]</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de:443" value="${escapeHtml(m?.target || "")}">`) +
      field(`<label for="mf-warndays">Warnung ab wie vielen Tagen vor Ablauf</label>`, `<input id="mf-warndays" type="number" min="1" max="180" value="${cfg.tlsWarnDays ?? 21}">`)
    );
  }
  if (kind === "blacklist") {
    return field(
      `<label for="mf-target">Hostname oder IPv4-Adresse</label>`,
      `<input id="mf-target" required placeholder="mail.kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">
       <p class="muted">DNSBLs führen ausschließlich IPv4-Adressen. Ein Hostname wird zur ersten A-Adresse aufgelöst.</p>`
    );
  }
  if (kind === "domain") {
    return (
      field(`<label for="mf-target">Domain</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label for="mf-domainwarn">Warnung ab wie vielen Tagen vor Ablauf</label>`,
        `<input id="mf-domainwarn" type="number" min="1" max="180" value="${cfg.domainWarnDays ?? 30}">
         <p class="muted">Manche Registrys (z. B. DENIC für .de) veröffentlichen kein Ablaufdatum — der Monitor prüft dann nur, ob Whois antwortet.</p>`
      )
    );
  }
  if (kind === "emailsec") {
    return (
      field(`<label for="mf-target">Domain</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label for="mf-dkim">Zusätzliche DKIM-Selektoren (kommagetrennt, optional)</label>`,
        `<input id="mf-dkim" placeholder="s1, mail" value="${escapeHtml((cfg.dkimSelectors || []).join(", "))}">
         <p class="muted">Gängige Selektoren werden ohnehin automatisch versucht.</p>`
      ) +
      field(
        `<label>DKIM verlangen</label>`,
        `<label class="chip"><input type="checkbox" id="mf-requiredkim" ${cfg.requireDkim ? "checked" : ""} style="margin-right:5px;">Ohne gefundenen DKIM-Selektor gilt der Monitor als gestört</label>`
      ) +
      field(
        `<label>DMARC-Durchsetzung verlangen</label>`,
        `<label class="chip"><input type="checkbox" id="mf-requiredmarc" ${cfg.requireDmarcEnforce ? "checked" : ""} style="margin-right:5px;">p=none gilt als gestört statt nur als Warnung</label>`
      )
    );
  }
  if (kind === "dnsdrift") {
    const selected = Array.isArray(cfg.types) && cfg.types.length ? cfg.types : DEFAULT_DRIFT_TYPES;
    return (
      field(`<label for="mf-target">Domain oder Hostname</label>`, `<input id="mf-target" required placeholder="kunde-beispiel.de" value="${escapeHtml(m?.target || "")}">`) +
      field(
        `<label>Überwachte Eintragstypen</label>`,
        `<div class="chips" id="mf-drift-types">${DRIFT_TYPES.map(
          (t) => `<label class="chip"><input type="checkbox" value="${t}" ${selected.includes(t) ? "checked" : ""} style="margin-right:5px;">${t}</label>`
        ).join("")}</div>
         <p class="muted">Die Basis wird beim Speichern erfasst. Ändern sich Ziel oder Typen, wird sie neu erfasst.</p>`
      )
    );
  }
  if (kind === "smtp") {
    return (
      // Kein zweites Port-Feld: ein Select neben einem Ziel, das selbst einen Port tragen darf,
      // hat den eingetippten `:2525` stillschweigend überschrieben. Das Ziel ist die eine Quelle.
      field(
        `<label for="mf-target">Mailserver (host[:port])</label>`,
        `<input id="mf-target" required placeholder="mail.kunde.de:587" value="${escapeHtml(m?.target || "")}">
         <p class="muted">Port 25 ist ausgehend auf vielen Servern gesperrt — für Prüfungen von hier meist 587 (STARTTLS) oder 465 (TLS) verwenden. Kein IPv6-Literal.</p>`
      ) +
      field(
        `<label>STARTTLS</label>`,
        `<label class="chip"><input type="checkbox" id="mf-starttls" ${cfg.starttls === false ? "" : "checked"} style="margin-right:5px;">STARTTLS nutzen, wenn der Server es anbietet</label>`
      ) +
      // 180 wie beim tls-Monitor: darüber lehnt validateKindConfig serverseitig ab.
      field(`<label for="mf-smtpwarn">Warnung ab wie vielen Tagen vor Zertifikatsablauf</label>`, `<input id="mf-smtpwarn" type="number" min="1" max="180" value="${cfg.tlsWarnDays ?? 21}">`)
    );
  }
  return "";
}

function collectMonitorConfig(kind) {
  if (kind === "http") {
    return {
      method: document.getElementById("mf-method").value,
      keyword: document.getElementById("mf-keyword").value || undefined,
      basicAuthUser: document.getElementById("mf-basic-user").value || undefined,
      basicAuthPass: document.getElementById("mf-basic-pass").value || undefined,
      maxLatencyMs: document.getElementById("mf-latency").value ? Number(document.getElementById("mf-latency").value) : undefined,
    };
  }
  if (kind === "dns") {
    return { dnsType: document.getElementById("mf-dnstype").value, dnsExpected: document.getElementById("mf-dnsexpected").value || undefined };
  }
  if (kind === "tls") {
    return { tlsWarnDays: Number(document.getElementById("mf-warndays").value) || 21 };
  }
  if (kind === "domain") {
    return { domainWarnDays: Number(document.getElementById("mf-domainwarn").value) || 30 };
  }
  if (kind === "emailsec") {
    const raw = document.getElementById("mf-dkim").value || "";
    const dkimSelectors = raw.split(",").map((s) => s.trim()).filter(Boolean);
    return {
      dkimSelectors,
      requireDkim: document.getElementById("mf-requiredkim").checked,
      requireDmarcEnforce: document.getElementById("mf-requiredmarc").checked,
    };
  }
  if (kind === "dnsdrift") {
    const types = [...document.querySelectorAll("#mf-drift-types input:checked")].map((el) => el.value);
    // Die Basis schickt der Client nie mit — sie wird ausschließlich serverseitig erfasst.
    return { types };
  }
  if (kind === "smtp") {
    // Kein `port`: der Port steht im Ziel (host[:port]). Schickte die Oberfläche hier einen mit,
    // gewänne er im Checker über die Eingabe des Admins.
    return {
      starttls: document.getElementById("mf-starttls").checked,
      tlsWarnDays: Number(document.getElementById("mf-smtpwarn").value) || 21,
    };
  }
  return {};
}

function openDialog(html) {
  const overlay = document.createElement("div");
  overlay.className = "overlay";
  overlay.innerHTML = `<div class="dialog-card">${html}</div>`;
  overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);
  return overlay;
}

// Never window.confirm()/alert() — those are native, block the whole tab (including any script
// trying to read the page, browser automation included) until a human clicks them, and don't
// match the rest of the app's look. Same .overlay/.dialog-card as every other dialog here.
function confirmDialog(message) {
  return new Promise((resolve) => {
    const overlay = openDialog(`
      <h2>Bestätigen</h2>
      <p>${escapeHtml(message)}</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="confirm-no">Abbrechen</button>
        <button type="button" class="btn btn-danger" id="confirm-yes">Löschen</button>
      </div>
    `);
    const finish = (result) => { overlay.remove(); resolve(result); };
    overlay.querySelector("#confirm-no").addEventListener("click", () => finish(false));
    overlay.querySelector("#confirm-yes").addEventListener("click", () => finish(true));
  });
}

// Every dialog across the app (monitor, heartbeat, maintenance window, incident, public page)
// picks a customer from a <select>, but nothing ever creates one — this is the one place that
// does, reachable from the "Kunden verwalten" button next to the customer filter on the
// Monitore tab.
async function openCustomersDialog() {
  await loadCustomers();
  let editingId = null;
  let showInactive = false;
  const overlay = openDialog(`
    <h2>Kunden verwalten</h2>
    <label class="chip" style="margin-bottom:var(--space-2);">
      <input type="checkbox" id="customers-show-inactive" style="margin-right:5px;">Inaktive anzeigen
    </label>
    <div id="customers-list"></div>
    <form id="customer-add-form" class="field-group" style="margin-top:var(--space-4);">
      ${field(`<label for="customer-name">Neuer Kunde</label>`, `<input id="customer-name" required placeholder="Kunde Beispiel GmbH">`)}
      <p class="muted" style="margin:0;">Adresse und Ansprechpartner pflegst du im Kundenstamm.</p>
      <p id="customer-error" class="field-error"></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="customers-close">Schließen</button>
        <button type="submit" class="btn btn-primary" id="customer-submit-btn">Anlegen</button>
      </div>
    </form>
  `);
  const nameInput = overlay.querySelector("#customer-name");
  const submitBtn = overlay.querySelector("#customer-submit-btn");
  // Wiederherstellen passiert im Kundenstamm, nicht hier — ein im Papierkorb liegender Kunde
  // bekommt deshalb nur noch Name, Wort "im Papierkorb" und den Link dorthin, kein Umbenennen/
  // Löschen mehr (beides würde hier ins Leere laufen bzw. ist am zentralen Datensatz ohnehin nicht
  // mehr sinnvoll).
  function renderList() {
    const listEl = overlay.querySelector("#customers-list");
    const visible = customersCache.filter((c) => c.active || showInactive);
    listEl.innerHTML =
      visible.length === 0
        ? `<p class="muted">${showInactive ? "Keine Kunden." : "Noch keine Kunden."}</p>`
        : `<ul class="list">${visible
            .map((c) => {
              const openLink = customersAppLink(c.centralId);
              const linkHtml = openLink ? ` <a href="${escapeHtml(openLink)}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>` : "";
              if (!c.active) {
                return `<li class="list-row">
                  ${escapeHtml(customerLabel(c))} <span class="badge">im Papierkorb</span>${linkHtml}
                </li>`;
              }
              return `<li class="list-row">
                ${escapeHtml(customerLabel(c))}
                ${linkHtml}
                <span style="float:right;">
                  <button type="button" class="btn btn-sm customer-edit-btn" data-id="${c.id}">Umbenennen</button>
                  <button type="button" class="btn btn-sm btn-danger customer-delete-btn" data-id="${c.id}">Löschen</button>
                </span>
              </li>`;
            })
            .join("")}</ul>`;
    listEl.querySelectorAll(".customer-edit-btn").forEach((btn) =>
      btn.addEventListener("click", () => {
        const c = customersCache.find((x) => String(x.id) === btn.dataset.id);
        if (!c) return;
        editingId = c.id;
        nameInput.value = c.name;
        submitBtn.textContent = "Speichern";
        nameInput.focus();
      })
    );
    listEl.querySelectorAll(".customer-delete-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!(await confirmDialog("Kunden wirklich entfernen? Zentral verwaltete Kunden werden nur deaktiviert, zugehörige Daten bleiben erhalten."))) return;
        try {
          await api(`/api/customers/${btn.dataset.id}`, { method: "DELETE" });
          await loadCustomers();
          renderList();
        } catch (err) {
          overlay.querySelector("#customer-error").textContent = err.message;
          announceError(err.message);
        }
      })
    );
  }
  renderList();
  overlay.querySelector("#customers-show-inactive").addEventListener("change", (e) => {
    showInactive = e.target.checked;
    renderList();
  });
  overlay.querySelector("#customers-close").addEventListener("click", () => { overlay.remove(); render(); });
  overlay.querySelector("#customer-add-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      if (editingId) {
        await api(`/api/customers/${editingId}`, { method: "PUT", body: { name: nameInput.value } });
      } else {
        await api("/api/customers", { method: "POST", body: { name: nameInput.value } });
      }
      editingId = null;
      submitBtn.textContent = "Anlegen";
      document.getElementById("customer-name").value = "";
      await loadCustomers();
      renderList();
    } catch (err) {
      overlay.querySelector("#customer-error").textContent = err.message;
      announceError(err.message);
    }
  });
}

function openMonitorDialog(monitor) {
  const overlay = openDialog(`
    <h2>${monitor ? "Monitor bearbeiten" : "Neuer Monitor"}</h2>
    <form id="monitor-form" class="field-group">
      ${field(`<label for="mf-name">Name</label>`, `<input id="mf-name" required value="${escapeHtml(monitor?.name || "")}">`)}
      ${field(`<label for="mf-customer">Kunde</label>`, `<select id="mf-customer">${customerOptionsHtml(monitor?.customerId)}</select>`)}
      ${field(
        `<label for="mf-kind">Typ</label>`,
        `<select id="mf-kind" ${monitor ? "disabled" : ""}>${SELECTABLE_KINDS.map((k) => `<option value="${k}" ${monitor?.kind === k ? "selected" : ""}>${KIND_LABELS[k]}</option>`).join("")}</select>`
      )}
      <div id="mf-kind-fields"></div>
      ${field(
        `<label for="mf-interval">Intervall (Minuten)</label>`,
        `<input id="mf-interval" type="number" min="1" max="1440" value="${monitor ? Math.round(monitor.intervalSeconds / 60) : 5}">
         <p class="muted" id="mf-interval-hint"></p>`
      )}
      ${field(`<label for="mf-retries">Wiederholungen vor „gestört“</label>`, `<input id="mf-retries" type="number" min="1" max="10" value="${monitor?.retriesBeforeDown || 2}">`)}
      <p id="mf-test-result" class="muted"></p>
      <div class="actions">
        <button type="button" class="btn" id="mf-test-btn">Verbindung testen</button>
        <button type="button" class="btn btn-ghost" id="mf-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  const kindSelect = overlay.querySelector("#mf-kind");
  const fieldsEl = overlay.querySelector("#mf-kind-fields");
  const intervalEl = overlay.querySelector("#mf-interval");
  const intervalHintEl = overlay.querySelector("#mf-interval-hint");
  // Die Grenzen sind je Art verschieden (ein Whois-Monitor im Minutentakt wäre Missbrauch) — das
  // Feld übernimmt sie, damit die Ablehnung nicht erst vom Server kommt.
  function applyIntervalBounds(setDefault) {
    const bounds = intervalBounds(kindSelect.value);
    intervalEl.min = String(Math.max(1, Math.round(bounds.min / 60)));
    intervalEl.max = String(Math.round(bounds.max / 60));
    intervalHintEl.textContent = `Erlaubt: ${fmtMinutes(bounds.min)} bis ${fmtMinutes(bounds.max)} · Standard ${fmtMinutes(bounds.default)}`;
    if (setDefault) intervalEl.value = String(Math.round(bounds.default / 60));
  }
  function refreshFields() {
    fieldsEl.innerHTML = monitorFormFields(kindSelect.value, monitor);
  }
  refreshFields();
  applyIntervalBounds(false);
  kindSelect.addEventListener("change", () => {
    refreshFields();
    applyIntervalBounds(true);
  });
  overlay.querySelector("#mf-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#mf-test-btn").addEventListener("click", async () => {
    const resultEl = overlay.querySelector("#mf-test-result");
    resultEl.textContent = "Prüfe...";
    try {
      const body = { kind: kindSelect.value, target: overlay.querySelector("#mf-target")?.value, config: collectMonitorConfig(kindSelect.value) };
      const result = await api("/api/monitors/preview-test", { method: "POST", body });
      resultEl.textContent = (result.up ? "✓ " : "✗ ") + (result.detail || "");
      resultEl.className = result.up ? "flash" : "flash-error";
    } catch (err) {
      resultEl.textContent = "Test fehlgeschlagen: " + err.message;
      resultEl.className = "flash-error";
      announceError("Test fehlgeschlagen: " + err.message);
    }
  });
  overlay.querySelector("#monitor-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = {
      name: overlay.querySelector("#mf-name").value,
      customerId: overlay.querySelector("#mf-customer").value || null,
      kind: kindSelect.value,
      target: overlay.querySelector("#mf-target")?.value,
      config: collectMonitorConfig(kindSelect.value),
      intervalSeconds: Number(overlay.querySelector("#mf-interval").value) * 60,
      retriesBeforeDown: Number(overlay.querySelector("#mf-retries").value),
    };
    try {
      if (monitor) await api(`/api/monitors/${monitor.id}`, { method: "PUT", body });
      else await api("/api/monitors", { method: "POST", body });
      overlay.remove();
      render();
    } catch (err) {
      overlay.querySelector("#mf-test-result").textContent = err.message;
      overlay.querySelector("#mf-test-result").className = "flash-error";
      announceError(err.message);
    }
  });
}

// --- „Letztes Ergebnis" je Monitor-Art ------------------------------------------------------
// Die fünf Domain-/Mail-Arten liefern eine meta, die mehr sagt als die eine detail-Zeile: welche
// Liste gelistet hat, welcher DNS-Eintrag sich geändert hat, welche Erweiterungen der Mailserver
// kann. Ohne diese Blöcke bliebe das nur in der Datenbank stehen.
function factRow(label, value) {
  return `<div class="fact"><span>${escapeHtml(label)}</span><span>${value}</span></div>`;
}
const ISSUE_SEVERITY_WORDS = { fail: "Fehler", warn: "Warnung", info: "Hinweis" };
const ISSUE_SEVERITY_BADGES = { fail: "badge-danger", warn: "badge-warn", info: "badge-info" };

function blacklistMetaHtml(meta) {
  const rows = [
    ...meta.listed.map((l) => ({ label: l.label || l.zone, badge: "badge-danger", word: "Gelistet", note: l.code || "" })),
    ...(meta.errors || []).map((e) => ({ label: e.label || e.zone, badge: "badge-warn", word: "Ohne Antwort", note: e.error || "" })),
    ...(meta.skipped || []).map((s) => ({ label: s.label || s.zone, badge: "", word: "Nicht abfragbar", note: s.reason || "" })),
  ];
  return `<div class="facts">${factRow("Geprüfte IP", `<span class="mono">${escapeHtml(meta.ip || "—")}</span>`)}${factRow("Listen mit Antwort", String(meta.checked ?? "—"))}</div>
    ${
      rows.length === 0
        ? `<p class="muted">Alle geprüften Listen haben geantwortet, keine Listung.</p>`
        : `<div class="table-wrap"><table class="data-table"><thead><tr><th>Liste</th><th>Ergebnis</th><th>Hinweis</th></tr></thead><tbody>
          ${rows.map((r) => `<tr><td>${escapeHtml(r.label)}</td><td><span class="badge ${r.badge}">${r.word}</span></td><td class="mono">${escapeHtml(r.note)}</td></tr>`).join("")}
        </tbody></table></div>`
    }`;
}

function domainMetaHtml(meta) {
  if (meta.unknownExpiry) {
    return `<div class="facts">${factRow("Ablaufdatum", "Registry veröffentlicht keines")}${factRow("Registrar", escapeHtml(meta.registrar || "—"))}</div>`;
  }
  return `<div class="facts">
    ${factRow("Läuft ab am", escapeHtml(meta.expiresAt ? new Date(meta.expiresAt).toLocaleDateString("de-DE") : "—"))}
    ${factRow("Verbleibende Tage", meta.daysRemaining == null ? "—" : String(meta.daysRemaining))}
    ${factRow("Registrar", escapeHtml(meta.registrar || "—"))}
  </div>`;
}

function emailsecMetaHtml(meta) {
  const issues = meta.issues || [];
  return `<div class="facts">
    ${factRow("SPF", meta.spf?.present ? `vorhanden · ${meta.spf.lookups} Lookups` : "fehlt")}
    ${factRow("DKIM", (meta.dkim?.found || []).length ? escapeHtml((meta.dkim.found || []).join(", ")) : "kein Selektor gefunden")}
    ${factRow("DMARC", meta.dmarc?.present ? `vorhanden · p=${escapeHtml(meta.dmarc.policy || "?")}` : "fehlt")}
  </div>
  ${
    issues.length === 0
      ? `<p class="muted">Keine Beanstandungen.</p>`
      : `<ul class="list">${issues
          .map(
            (i) =>
              `<li class="list-row"><span class="badge ${ISSUE_SEVERITY_BADGES[i.severity] || ""}">${ISSUE_SEVERITY_WORDS[i.severity] || i.severity}</span> ${escapeHtml(i.text)}</li>`
          )
          .join("")}</ul>`
  }`;
}

function dnsdriftMetaHtml(meta, isAdmin) {
  const diff = meta.diff || [];
  return `<div class="facts">${factRow("Basis erfasst am", meta.baselineAt ? fmtDate(meta.baselineAt) : "—")}</div>
    ${
      diff.length === 0
        ? `<p class="muted">Keine Abweichung zur Basis.</p>`
        : `<div class="table-wrap"><table class="data-table"><thead><tr><th>Typ</th><th>Neu (+)</th><th>Entfallen (−)</th></tr></thead><tbody>
          ${diff
            .map(
              (d) =>
                `<tr><td>${escapeHtml(d.type)}</td><td class="mono">${(d.added || []).map((v) => escapeHtml(v)).join("<br>") || "—"}</td><td class="mono">${(d.removed || []).map((v) => escapeHtml(v)).join("<br>") || "—"}</td></tr>`
            )
            .join("")}
        </tbody></table></div>`
    }
    ${isAdmin ? `<div class="actions"><button type="button" class="btn btn-sm" id="md-rebaseline">Neue Basis übernehmen</button><span id="md-rebaseline-result" class="muted"></span></div>` : ""}`;
}

function smtpMetaHtml(meta) {
  return `<div class="facts">
    ${factRow("Begrüßung", `<span class="mono">${escapeHtml(meta.banner || "—")}</span>`)}
    ${factRow("Transportverschlüsselung", meta.starttls === true ? "aktiv" : meta.starttls === false ? "nicht angeboten" : "unbekannt")}
    ${factRow("Zertifikat gültig bis", meta.tlsValidTo ? `${escapeHtml(new Date(meta.tlsValidTo).toLocaleDateString("de-DE"))} (noch ${meta.tlsDaysRemaining} Tage)` : "—")}
    ${factRow("PTR (Reverse-DNS)", (meta.ptr || []).length ? `<span class="mono">${escapeHtml((meta.ptr || []).join(", "))}</span>` : "keiner")}
    ${factRow("Erweiterungen", (meta.extensions || []).length ? `<span class="mono">${escapeHtml((meta.extensions || []).join(", "))}</span>` : "—")}
  </div>`;
}

function monitorMetaHtml(m, isAdmin) {
  const meta = m.state.lastMeta;
  if (!meta) return "";
  let inner = "";
  if (m.kind === "blacklist") inner = blacklistMetaHtml(meta);
  else if (m.kind === "domain") inner = domainMetaHtml(meta);
  else if (m.kind === "emailsec") inner = emailsecMetaHtml(meta);
  else if (m.kind === "dnsdrift") inner = dnsdriftMetaHtml(meta, isAdmin);
  else if (m.kind === "smtp") inner = smtpMetaHtml(meta);
  if (!inner) return "";
  return `<h3 style="margin-top:var(--space-4);">Letztes Ergebnis</h3>${inner}`;
}

async function openMonitorDetail(id) {
  const m = await api(`/api/monitors/${id}`);
  const overlay = openDialog(`
    <h2>${escapeHtml(m.name)}</h2>
    <p>${stateBadge(m.state.state)}${m.state.lastMeta?.warn ? ` <span class="badge badge-warn">Warnung</span>` : ""} <span class="muted">${escapeHtml(m.state.lastDetail || "")}</span></p>
    <div class="table-wrap" style="margin:var(--space-3) 0;">${sparklineSvg(m.recentChecks)}</div>
    <div class="facts">
      <div class="fact"><span>Verfügbarkeit 24 h</span><span>${fmtPct(m.availability.h24)}</span></div>
      <div class="fact"><span>Verfügbarkeit 7 Tage</span><span>${fmtPct(m.availability.d7)}</span></div>
      <div class="fact"><span>Verfügbarkeit 30 Tage</span><span>${fmtPct(m.availability.d30)}</span></div>
      <div class="fact"><span>Verfügbarkeit 90 Tage</span><span>${fmtPct(m.availability.d90)}</span></div>
    </div>
    ${monitorMetaHtml(m, me.isAdmin)}
    <h3 style="margin-top:var(--space-4);">Letzte Vorfälle</h3>
    ${
      m.incidents.length === 0
        ? `<p class="muted">Keine bekannten Ausfälle.</p>`
        : `<div class="table-wrap"><table class="data-table"><thead><tr><th>Beginn</th><th>Ende</th><th>Ursache</th></tr></thead><tbody>
        ${m.incidents.map((i) => `<tr><td class="mono">${fmtDate(i.startedAt)}</td><td class="mono">${i.resolvedAt ? fmtDate(i.resolvedAt) : "andauernd"}</td><td>${escapeHtml(i.cause || "—")}</td></tr>`).join("")}
      </tbody></table></div>`
    }
    <div class="actions">
      ${m.locked ? "" : `<button type="button" class="btn btn-danger" id="md-delete">Löschen</button><button type="button" class="btn" id="md-toggle">${m.active ? "Pausieren" : "Fortsetzen"}</button><button type="button" class="btn" id="md-edit">Bearbeiten</button>`}
      <button type="button" class="btn btn-ghost" id="md-close">Schließen</button>
    </div>
  `);
  overlay.querySelector("#md-close").addEventListener("click", () => overlay.remove());
  const rebaselineBtn = overlay.querySelector("#md-rebaseline");
  if (rebaselineBtn) {
    rebaselineBtn.addEventListener("click", async () => {
      const resultEl = overlay.querySelector("#md-rebaseline-result");
      rebaselineBtn.disabled = true;
      resultEl.textContent = "Erfasse neue Basis...";
      resultEl.className = "muted";
      try {
        const data = await api(`/api/monitors/${m.id}/rebaseline`, { method: "POST" });
        resultEl.textContent = `Neue Basis vom ${fmtDate(data.baselineAt)} übernommen.`;
        resultEl.className = "flash";
        overlay.remove();
        render();
      } catch (err) {
        resultEl.textContent = "Fehlgeschlagen: " + err.message;
        resultEl.className = "flash-error";
        announceError("Fehlgeschlagen: " + err.message);
        rebaselineBtn.disabled = false;
      }
    });
  }
  if (!m.locked) {
    overlay.querySelector("#md-edit").addEventListener("click", () => { overlay.remove(); openMonitorDialog(m); });
    overlay.querySelector("#md-toggle").addEventListener("click", async () => {
      await api(`/api/monitors/${m.id}`, { method: "PUT", body: { name: m.name, customerId: m.customerId, target: m.target, config: m.config, intervalSeconds: m.intervalSeconds, retriesBeforeDown: m.retriesBeforeDown, active: !m.active } });
      overlay.remove();
      render();
    });
    overlay.querySelector("#md-delete").addEventListener("click", async () => {
      if (!(await confirmDialog(`„${m.name}“ wirklich löschen?`))) return;
      await api(`/api/monitors/${m.id}`, { method: "DELETE" });
      overlay.remove();
      render();
    });
  }
}

// --- Heartbeats ------------------------------------------------------------------------------
async function renderHeartbeats() {
  await loadCustomers();
  const data = await api("/api/monitors?kind=heartbeat&locked=false");
  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-4);"><span class="spacer"></span>${me.isAdmin ? `<button class="btn btn-primary" id="add-hb-btn">+ Heartbeat</button>` : ""}</div>
    <div id="hb-body"></div>
  `;
  if (me.isAdmin) document.getElementById("add-hb-btn").addEventListener("click", () => openHeartbeatDialog(null));
  const body = document.getElementById("hb-body");
  if (data.monitors.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Keine Heartbeats</h2><p>Für Backup-Jobs, Cron-Skripte oder Agenten, die sich selbst melden sollen.</p></div>`;
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <thead><tr><th>Name</th><th>Kunde</th><th>Zustand</th><th>Erwartet alle</th><th>Kulanz</th><th></th></tr></thead>
    <tbody>${data.monitors
      .map(
        (m) => `<tr>
      <td>${escapeHtml(m.name)}</td>
      <td>${escapeHtml(customerName(m.customerId) || "—")}</td>
      <td>${stateBadge(m.state.state)} <span class="muted">${escapeHtml(m.state.lastDetail || "")}</span></td>
      <td>${Math.round((m.config.heartbeatIntervalSec || 0) / 60)} min</td>
      <td>${Math.round((m.config.heartbeatGraceSec || 0) / 60)} min</td>
      <td><button class="btn btn-sm hb-url-btn" data-id="${m.id}">URL / Snippets</button> ${me.isAdmin ? `<button class="btn btn-sm hb-delete-btn" data-id="${m.id}">Löschen</button>` : ""}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".hb-url-btn").forEach((btn) => btn.addEventListener("click", () => openHeartbeatUrlDialog(Number(btn.dataset.id))));
  body.querySelectorAll(".hb-delete-btn").forEach((btn) =>
    btn.addEventListener("click", async () => {
      if (!(await confirmDialog("Heartbeat wirklich löschen?"))) return;
      await api(`/api/monitors/${btn.dataset.id}`, { method: "DELETE" });
      renderHeartbeats();
    })
  );
}

function openHeartbeatDialog() {
  const overlay = openDialog(`
    <h2>Neuer Heartbeat</h2>
    <form id="hb-form" class="field-group">
      ${field(`<label for="hb-name">Name</label>`, `<input id="hb-name" required placeholder="Backup Kunde XY">`)}
      ${field(`<label for="hb-customer">Kunde</label>`, `<select id="hb-customer">${customerOptionsHtml(null)}</select>`)}
      ${field(`<label for="hb-interval">Erwartet alle (Minuten)</label>`, `<input id="hb-interval" type="number" min="1" value="1440">`)}
      ${field(`<label for="hb-grace">Kulanz (Minuten)</label>`, `<input id="hb-grace" type="number" min="1" value="60">`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="hb-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  overlay.querySelector("#hb-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#hb-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = {
      name: document.getElementById("hb-name").value,
      customerId: document.getElementById("hb-customer").value || null,
      kind: "heartbeat",
      config: { heartbeatIntervalSec: Number(document.getElementById("hb-interval").value) * 60, heartbeatGraceSec: Number(document.getElementById("hb-grace").value) * 60 },
    };
    const created = await api("/api/monitors", { method: "POST", body });
    overlay.remove();
    await renderHeartbeats();
    openHeartbeatUrlDialog(created.id);
  });
}

async function openHeartbeatUrlDialog(id) {
  const data = await api(`/api/monitors/${id}/heartbeat-url`);
  const overlay = openDialog(`
    <h2>Heartbeat-Adresse</h2>
    <p class="muted">Diese Adresse muss der Job/Cron/Agent regelmäßig aufrufen. Das Token ist geheim — wie ein Passwort behandeln.</p>
    ${maskedFieldHtml("hb-url-field", data.url)}
    <label style="margin-top:var(--space-3);">bash / cron</label>
    <pre class="mono" style="white-space:pre-wrap; background:var(--card); border:1px solid var(--border); border-radius:var(--radius-sm); padding:var(--space-2);">${escapeHtml(data.snippets.bash)}</pre>
    <label>PowerShell</label>
    <pre class="mono" style="white-space:pre-wrap; background:var(--card); border:1px solid var(--border); border-radius:var(--radius-sm); padding:var(--space-2);">${escapeHtml(data.snippets.powershell)}</pre>
    <div class="actions"><button type="button" class="btn btn-primary" id="hb-url-close">Schließen</button></div>
  `);
  wireMaskedFields(overlay);
  overlay.querySelector("#hb-url-close").addEventListener("click", () => overlay.remove());
}

// --- Alarme ----------------------------------------------------------------------------------
const CHANNEL_TYPE_LABELS = { webhook_teams: "Microsoft Teams", webhook_slack: "Slack", webhook_discord: "Discord", webhook_generic: "Webhook (allgemein)", email: "E-Mail" };

async function renderAlerts() {
  const [channels, rules, log, emailInfo, monitorsData] = await Promise.all([
    api("/api/alert-channels"), api("/api/alert-rules"), api("/api/alert-log"), api("/api/alerts/email-available"), api("/api/monitors?locked=false"),
  ]);
  const monitors = monitorsData.monitors;
  view.innerHTML = `
    <section class="card">
      <div class="toolbar"><h2 style="margin:0;">Kanäle</h2><span class="spacer"></span>${me.isAdmin ? `<button class="btn btn-primary" id="add-channel-btn">+ Kanal</button>` : ""}</div>
      ${
        channels.channels.length === 0
          ? `<p class="muted">Noch kein Alarmkanal eingerichtet.</p>`
          : `<div class="table-wrap"><table class="data-table"><thead><tr><th>Name</th><th>Typ</th><th>Ziel</th><th></th></tr></thead><tbody>
        ${channels.channels
          .map(
            (c) => `<tr>
          <td>${escapeHtml(c.name)}${c.active ? "" : ` <span class="badge">inaktiv</span>`}</td>
          <td>${CHANNEL_TYPE_LABELS[c.type] || c.type}</td>
          <td>${c.config.url ? maskedFieldHtml(`ch-url-${c.id}`, c.config.url) : escapeHtml(c.config.to || "—")}</td>
          <td><button class="btn btn-sm ch-test-btn" data-id="${c.id}">Test</button> ${me.isAdmin ? `<button class="btn btn-sm ch-delete-btn" data-id="${c.id}">Löschen</button>` : ""}</td>
        </tr>`
          )
          .join("")}
      </tbody></table></div>`
      }
    </section>
    <section class="card" style="margin-top:var(--space-5);">
      <div class="toolbar"><h2 style="margin:0;">Regeln</h2><span class="spacer"></span>${me.isAdmin && channels.channels.length > 0 ? `<button class="btn btn-primary" id="add-rule-btn">+ Regel</button>` : ""}</div>
      ${
        rules.rules.length === 0
          ? `<p class="muted">Noch keine Alarmregel — ohne Regel wird kein Kanal benachrichtigt.</p>`
          : `<div class="table-wrap"><table class="data-table"><thead><tr><th>Monitor</th><th>Kanal</th><th>Eskalation</th><th>Wiederholung</th><th></th></tr></thead><tbody>
        ${rules.rules
          .map((r) => {
            const monitor = monitors.find((m) => m.id === r.monitorId);
            const channel = channels.channels.find((c) => c.id === r.channelId);
            return `<tr><td>${monitor ? escapeHtml(monitor.name) : "Alle Monitore"}</td><td>${channel ? escapeHtml(channel.name) : "—"}</td><td>${r.escalateAfterMinutes ? r.escalateAfterMinutes + " min" : "—"}</td><td>${r.repeatMinutes ? r.repeatMinutes + " min" : "—"}</td><td>${me.isAdmin ? `<button class="btn btn-sm rule-delete-btn" data-id="${r.id}">Löschen</button>` : ""}</td></tr>`;
          })
          .join("")}
      </tbody></table></div>`
      }
    </section>
    <section class="card" style="margin-top:var(--space-5);">
      <h2>Alarm-Verlauf</h2>
      ${
        log.log.length === 0
          ? `<p class="muted">Noch keine Alarme ausgelöst.</p>`
          : `<div class="table-wrap"><table class="data-table"><thead><tr><th>Zeit</th><th>Art</th><th>Erfolg</th><th>Details</th></tr></thead><tbody>
        ${log.log
          .slice(0, 50)
          .map((l) => `<tr><td class="mono">${fmtDate(l.ts)}</td><td>${l.kind}</td><td>${l.success ? "✓" : "✗"}</td><td>${escapeHtml(l.detail || "")}</td></tr>`)
          .join("")}
      </tbody></table></div>`
      }
    </section>
  `;
  wireMaskedFields(view);
  view.querySelectorAll(".ch-test-btn").forEach((btn) =>
    btn.addEventListener("click", async () => {
      btn.textContent = "…";
      try {
        await api(`/api/alert-channels/${btn.dataset.id}/test`, { method: "POST" });
        btn.textContent = "✓ gesendet";
      } catch (err) {
        btn.textContent = "Fehlgeschlagen";
      }
      setTimeout(() => (btn.textContent = "Test"), 2000);
    })
  );
  if (me.isAdmin) {
    view.querySelectorAll(".ch-delete-btn").forEach((btn) => btn.addEventListener("click", async () => { await api(`/api/alert-channels/${btn.dataset.id}`, { method: "DELETE" }); renderAlerts(); }));
    view.querySelectorAll(".rule-delete-btn").forEach((btn) => btn.addEventListener("click", async () => { await api(`/api/alert-rules/${btn.dataset.id}`, { method: "DELETE" }); renderAlerts(); }));
    const addChBtn = document.getElementById("add-channel-btn");
    if (addChBtn) addChBtn.addEventListener("click", () => openChannelDialog(emailInfo.available));
    const addRuleBtn = document.getElementById("add-rule-btn");
    if (addRuleBtn) addRuleBtn.addEventListener("click", () => openRuleDialog(monitors, channels.channels));
  }
}

function openChannelDialog(emailAvailable) {
  const types = ["webhook_teams", "webhook_slack", "webhook_discord", "webhook_generic"].concat(emailAvailable ? ["email"] : []);
  const overlay = openDialog(`
    <h2>Neuer Alarmkanal</h2>
    <form id="ch-form" class="field-group">
      ${field(`<label for="ch-name">Name</label>`, `<input id="ch-name" required placeholder="Teams — IT-Team">`)}
      ${field(`<label for="ch-type">Typ</label>`, `<select id="ch-type">${types.map((t) => `<option value="${t}">${CHANNEL_TYPE_LABELS[t]}</option>`).join("")}</select>`)}
      <div id="ch-target-field"></div>
      <p id="ch-error" class="field-error"></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="ch-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  const typeSelect = overlay.querySelector("#ch-type");
  const targetField = overlay.querySelector("#ch-target-field");
  function refresh() {
    targetField.innerHTML =
      typeSelect.value === "email"
        ? field(`<label for="ch-to">Empfänger-E-Mail</label>`, `<input id="ch-to" type="email" required>`)
        : field(`<label for="ch-url">Webhook-URL</label>`, `<input id="ch-url" type="url" required placeholder="https://...">`);
  }
  refresh();
  typeSelect.addEventListener("change", refresh);
  overlay.querySelector("#ch-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#ch-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const config = typeSelect.value === "email" ? { to: document.getElementById("ch-to").value } : { url: document.getElementById("ch-url").value };
    try {
      await api("/api/alert-channels", { method: "POST", body: { name: document.getElementById("ch-name").value, type: typeSelect.value, config } });
      overlay.remove();
      renderAlerts();
    } catch (err) {
      overlay.querySelector("#ch-error").textContent = err.message;
      announceError(err.message);
    }
  });
}

function openRuleDialog(monitors, channels) {
  const overlay = openDialog(`
    <h2>Neue Alarmregel</h2>
    <form id="rule-form" class="field-group">
      ${field(`<label for="rule-monitor">Monitor</label>`, `<select id="rule-monitor"><option value="">Alle Monitore</option>${monitors.map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join("")}</select>`)}
      ${field(`<label for="rule-channel">Kanal</label>`, `<select id="rule-channel">${channels.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select>`)}
      ${field(`<label for="rule-escalate">Eskalation nach (Minuten, optional)</label>`, `<input id="rule-escalate" type="number" min="1">`)}
      ${field(`<label for="rule-repeat">Wiederholung alle (Minuten, optional)</label>`, `<input id="rule-repeat" type="number" min="1">`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rule-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  overlay.querySelector("#rule-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#rule-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = {
      monitorId: document.getElementById("rule-monitor").value || null,
      channelId: Number(document.getElementById("rule-channel").value),
      escalateAfterMinutes: document.getElementById("rule-escalate").value ? Number(document.getElementById("rule-escalate").value) : null,
      repeatMinutes: document.getElementById("rule-repeat").value ? Number(document.getElementById("rule-repeat").value) : null,
    };
    await api("/api/alert-rules", { method: "POST", body });
    overlay.remove();
    renderAlerts();
  });
}

// --- Wartung & Störungen ----------------------------------------------------------------------
const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const INCIDENT_STATUS_LABELS = { investigating: "Wird untersucht", identified: "Ursache erkannt", monitoring: "Wird beobachtet", resolved: "Behoben" };

async function renderMaintenance() {
  await loadCustomers();
  const [windows, incidents, monitorsData] = await Promise.all([api("/api/maintenance"), api("/api/incidents/manual"), api("/api/monitors?locked=false")]);
  view.innerHTML = `
    <section class="card">
      <div class="toolbar"><h2 style="margin:0;">Wartungsfenster</h2><span class="spacer"></span>${me.isAdmin ? `<button class="btn btn-primary" id="add-window-btn">+ Fenster</button>` : ""}</div>
      ${
        windows.windows.length === 0
          ? `<p class="muted">Keine Wartungsfenster eingerichtet.</p>`
          : `<div class="table-wrap"><table class="data-table"><thead><tr><th>Titel</th><th>Art</th><th>Wann</th><th>Aktiv jetzt</th><th></th></tr></thead><tbody>
        ${windows.windows
          .map(
            (w) => `<tr>
          <td>${escapeHtml(w.title)}</td>
          <td>${w.kind === "once" ? "Einmalig" : "Wöchentlich"}</td>
          <td>${w.kind === "once" ? `${fmtDate(w.startTs)} – ${fmtDate(w.endTs)}` : `${WEEKDAYS[w.weekday]}, ${String(Math.floor(w.startMinute / 60)).padStart(2, "0")}:${String(w.startMinute % 60).padStart(2, "0")} (${w.durationMinutes} min)`}</td>
          <td>${w.active ? `<span class="badge badge-info">läuft</span>` : ""}</td>
          <td>${me.isAdmin ? `<button class="btn btn-sm win-delete-btn" data-id="${w.id}">Löschen</button>` : ""}</td>
        </tr>`
          )
          .join("")}
      </tbody></table></div>`
      }
    </section>
    <section class="card" style="margin-top:var(--space-5);">
      <div class="toolbar"><h2 style="margin:0;">Störungsmeldungen</h2><span class="spacer"></span>${me.isAdmin ? `<button class="btn btn-primary" id="add-incident-btn">+ Störung melden</button>` : ""}</div>
      ${
        incidents.incidents.length === 0
          ? `<p class="muted">Keine Störungsmeldungen.</p>`
          : incidents.incidents
              .map(
                (i) => `<div class="card card-sm" style="margin-bottom:var(--space-3);">
          <div class="toolbar"><strong>${escapeHtml(i.title)}</strong><span class="badge ${i.status === "resolved" ? "badge-ok" : "badge-warn"}">${INCIDENT_STATUS_LABELS[i.status] || i.status}</span><span class="muted">${escapeHtml(customerName(i.customerId) || "")}</span><span class="spacer"></span>${me.isAdmin && i.status !== "resolved" ? `<button class="btn btn-sm inc-update-btn" data-id="${i.id}">Update hinzufügen</button>` : ""}</div>
          <div class="stack-sm" style="margin-top:var(--space-2);">${i.updates.map((u) => `<div class="muted mono" style="font-size:var(--fs-xs);">${fmtDate(u.ts)} — ${INCIDENT_STATUS_LABELS[u.status] || u.status}${u.message ? ": " + escapeHtml(u.message) : ""}</div>`).join("")}</div>
        </div>`
              )
              .join("")
      }
    </section>
  `;
  if (me.isAdmin) {
    document.getElementById("add-window-btn")?.addEventListener("click", () => openWindowDialog(monitorsData.monitors));
    document.getElementById("add-incident-btn")?.addEventListener("click", () => openIncidentDialog());
    view.querySelectorAll(".win-delete-btn").forEach((btn) => btn.addEventListener("click", async () => { await api(`/api/maintenance/${btn.dataset.id}`, { method: "DELETE" }); renderMaintenance(); }));
    view.querySelectorAll(".inc-update-btn").forEach((btn) => btn.addEventListener("click", () => openIncidentUpdateDialog(Number(btn.dataset.id))));
  }
}

function openWindowDialog(monitors) {
  const overlay = openDialog(`
    <h2>Neues Wartungsfenster</h2>
    <form id="win-form" class="field-group">
      ${field(`<label for="win-title">Titel</label>`, `<input id="win-title" required placeholder="Firmware-Update Firewall">`)}
      ${field(`<label for="win-customer">Kunde (optional, sonst nur der gewählte Monitor)</label>`, `<select id="win-customer">${customerOptionsHtml(null)}</select>`)}
      ${field(
        `<label for="win-monitor">Monitor (optional, sonst ganzer Kunde)</label>`,
        `<select id="win-monitor"><option value="">— alle Monitore des Kunden —</option>${monitors.map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join("")}</select>`
      )}
      ${field(`<label for="win-kind">Art</label>`, `<select id="win-kind"><option value="once">Einmalig</option><option value="weekly">Wöchentlich</option></select>`)}
      <div id="win-kind-fields"></div>
      <p id="win-error" class="field-error"></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="win-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  const kindSelect = overlay.querySelector("#win-kind");
  const fieldsEl = overlay.querySelector("#win-kind-fields");
  function refresh() {
    if (kindSelect.value === "once") {
      fieldsEl.innerHTML =
        field(`<label for="win-start">Beginn</label>`, `<input id="win-start" type="datetime-local" required>`) +
        field(`<label for="win-end">Ende</label>`, `<input id="win-end" type="datetime-local" required>`);
    } else {
      fieldsEl.innerHTML =
        field(`<label for="win-weekday">Wochentag</label>`, `<select id="win-weekday">${WEEKDAYS.map((d, i) => `<option value="${i}">${d}</option>`).join("")}</select>`) +
        field(`<label for="win-time">Beginn (UTC)</label>`, `<input id="win-time" type="time" required value="02:00">`) +
        field(`<label for="win-duration">Dauer (Minuten)</label>`, `<input id="win-duration" type="number" min="1" required value="60">`);
    }
  }
  refresh();
  kindSelect.addEventListener("change", refresh);
  overlay.querySelector("#win-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#win-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = { title: document.getElementById("win-title").value, customerId: document.getElementById("win-customer").value || null, monitorId: document.getElementById("win-monitor").value || null, kind: kindSelect.value };
    if (kindSelect.value === "once") {
      body.startTs = new Date(document.getElementById("win-start").value).getTime();
      body.endTs = new Date(document.getElementById("win-end").value).getTime();
    } else {
      body.weekday = Number(document.getElementById("win-weekday").value);
      const [h, min] = document.getElementById("win-time").value.split(":").map(Number);
      body.startMinute = h * 60 + min;
      body.durationMinutes = Number(document.getElementById("win-duration").value);
    }
    try {
      await api("/api/maintenance", { method: "POST", body });
      overlay.remove();
      renderMaintenance();
    } catch (err) {
      overlay.querySelector("#win-error").textContent = err.message;
      announceError(err.message);
    }
  });
}

function openIncidentDialog() {
  const overlay = openDialog(`
    <h2>Störung melden</h2>
    <form id="inc-form" class="field-group">
      ${field(`<label for="inc-title">Titel</label>`, `<input id="inc-title" required placeholder="Internetausfall Kunde XY">`)}
      ${field(`<label for="inc-customer">Kunde</label>`, `<select id="inc-customer">${customerOptionsHtml(null)}</select>`)}
      ${field(`<label for="inc-status">Status</label>`, `<select id="inc-status">${Object.entries(INCIDENT_STATUS_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>`)}
      ${field(`<label for="inc-message">Beschreibung</label>`, `<textarea id="inc-message" rows="3"></textarea>`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="inc-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Melden</button>
      </div>
    </form>
  `);
  overlay.querySelector("#inc-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#inc-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = { title: document.getElementById("inc-title").value, customerId: document.getElementById("inc-customer").value || null, status: document.getElementById("inc-status").value, message: document.getElementById("inc-message").value || null };
    await api("/api/incidents/manual", { method: "POST", body });
    overlay.remove();
    renderMaintenance();
  });
}

function openIncidentUpdateDialog(id) {
  const overlay = openDialog(`
    <h2>Update hinzufügen</h2>
    <form id="incu-form" class="field-group">
      ${field(`<label for="incu-status">Status</label>`, `<select id="incu-status">${Object.entries(INCIDENT_STATUS_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>`)}
      ${field(`<label for="incu-message">Nachricht</label>`, `<textarea id="incu-message" rows="3"></textarea>`)}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="incu-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#incu-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#incu-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = { status: document.getElementById("incu-status").value, message: document.getElementById("incu-message").value || null };
    await api(`/api/incidents/manual/${id}/updates`, { method: "POST", body });
    overlay.remove();
    renderMaintenance();
  });
}

// --- Kunden-Seiten -----------------------------------------------------------------------------
async function renderPublicPages() {
  await loadCustomers();
  const [pages, monitorsData] = await Promise.all([api("/api/public-pages"), api("/api/monitors")]);
  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-4);"><span class="spacer"></span>${me.isAdmin ? `<button class="btn btn-primary" id="add-page-btn">+ Kunden-Statusseite</button>` : ""}</div>
    <div id="pages-body"></div>
  `;
  // Locked monitors (this stack's own internal services, TLS-cert watches, the backup heartbeat)
  // never belong on a customer-facing page — offering them here would make it one accidental
  // checkbox away from exposing internal infrastructure to a customer.
  const selectableMonitors = monitorsData.monitors.filter((m) => !m.locked);
  if (me.isAdmin) document.getElementById("add-page-btn").addEventListener("click", () => openPageDialog(selectableMonitors));
  const body = document.getElementById("pages-body");
  if (pages.pages.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Keine Kunden-Statusseiten</h2><p>Eine öffentliche Seite zeigt nur freigegebene Monitore mit freundlichen Namen — ohne Anmeldung.</p></div>`;
    return;
  }
  body.innerHTML = pages.pages
    .map(
      (p) => `<div class="card card-sm" style="margin-bottom:var(--space-3);">
      <div class="toolbar"><strong>${escapeHtml(p.title)}</strong>${p.revoked ? `<span class="badge">widerrufen</span>` : `<span class="badge badge-ok">aktiv</span>`}<span class="muted">${escapeHtml(customerName(p.customerId) || "")}</span><span class="spacer"></span>
        ${me.isAdmin ? `<button class="btn btn-sm page-revoke-btn" data-id="${p.id}" data-revoked="${p.revoked}">${p.revoked ? "Wieder freigeben" : "Widerrufen"}</button><button class="btn btn-sm page-delete-btn" data-id="${p.id}">Löschen</button>` : ""}
      </div>
      <div style="margin-top:var(--space-2); max-width:420px;">${maskedFieldHtml(`page-url-${p.id}`, p.url)}</div>
      <p class="muted" style="margin-top:var(--space-2);">${p.monitors.length} Monitor(e) sichtbar</p>
    </div>`
    )
    .join("");
  wireMaskedFields(body);
  if (me.isAdmin) {
    body.querySelectorAll(".page-revoke-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        await api(`/api/public-pages/${btn.dataset.id}`, { method: "PUT", body: { revoked: btn.dataset.revoked !== "true" } });
        renderPublicPages();
      })
    );
    body.querySelectorAll(".page-delete-btn").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!(await confirmDialog("Seite wirklich löschen? Der Link funktioniert danach nicht mehr."))) return;
        await api(`/api/public-pages/${btn.dataset.id}`, { method: "DELETE" });
        renderPublicPages();
      })
    );
  }
}

function openPageDialog(monitors) {
  const overlay = openDialog(`
    <h2>Neue Kunden-Statusseite</h2>
    <form id="page-form" class="field-group">
      ${field(`<label for="page-title">Titel</label>`, `<input id="page-title" required placeholder="Status — Kunde XY">`)}
      ${field(`<label for="page-customer">Kunde</label>`, `<select id="page-customer">${customerOptionsHtml(null)}</select>`)}
      ${field(
        `<label>Sichtbare Monitore</label>`,
        `<div class="chips" id="page-monitor-chips">${monitors.map((m) => `<label class="chip"><input type="checkbox" value="${m.id}" style="margin-right:5px;">${escapeHtml(m.name)}</label>`).join("")}</div>`
      )}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="page-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  overlay.querySelector("#page-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#page-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const monitorIds = [...overlay.querySelectorAll('#page-monitor-chips input:checked')].map((el) => Number(el.value));
    const body = { title: document.getElementById("page-title").value, customerId: document.getElementById("page-customer").value || null, monitorIds };
    await api("/api/public-pages", { method: "POST", body });
    overlay.remove();
    renderPublicPages();
  });
}

// --- Berichte (SLA) -----------------------------------------------------------------------------
async function renderReports() {
  await loadCustomers();
  view.innerHTML = `
    <section class="card">
      <h2>SLA-Bericht</h2>
      <form id="sla-form" class="field-group">
        ${field(`<label for="sla-customer">Kunde</label>`, `<select id="sla-customer">${customerOptionsHtml(null)}</select>`)}
        ${field(
          `<label for="sla-preset">Zeitraum</label>`,
          `<select id="sla-preset"><option value="month">Letzter Monat</option><option value="quarter">Letztes Quartal</option><option value="custom">Frei wählen</option></select>`
        )}
        <div id="sla-custom-range" class="hidden">
          ${field(`<label for="sla-from">Von</label>`, `<input id="sla-from" type="date">`)}
          ${field(`<label for="sla-to">Bis</label>`, `<input id="sla-to" type="date">`)}
        </div>
        <p id="sla-error" class="field-error"></p>
        <div class="actions">
          <button type="submit" class="btn btn-primary">Als PDF herunterladen</button>
          <button type="button" class="btn" id="sla-preview-btn">Vorschau anzeigen</button>
        </div>
      </form>
      <div id="sla-preview"></div>
    </section>
  `;
  const presetSelect = document.getElementById("sla-preset");
  const customRange = document.getElementById("sla-custom-range");
  presetSelect.addEventListener("change", () => customRange.classList.toggle("hidden", presetSelect.value !== "custom"));

  function computeRange() {
    const now = new Date();
    if (presetSelect.value === "custom") {
      return { from: new Date(document.getElementById("sla-from").value).getTime(), to: new Date(document.getElementById("sla-to").value).getTime() };
    }
    if (presetSelect.value === "quarter") {
      const to = now.getTime();
      const from = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate()).getTime();
      return { from, to };
    }
    const to = now.getTime();
    const from = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate()).getTime();
    return { from, to };
  }

  const slaError = document.getElementById("sla-error");
  document.getElementById("sla-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const customerId = document.getElementById("sla-customer").value;
    if (!customerId) { slaError.textContent = "Bitte Kunden wählen."; return; }
    slaError.textContent = "";
    const { from, to } = computeRange();
    window.open(`/api/sla?customerId=${customerId}&from=${from}&to=${to}&format=pdf`, "_blank");
  });
  document.getElementById("sla-preview-btn").addEventListener("click", async () => {
    const customerId = document.getElementById("sla-customer").value;
    if (!customerId) { slaError.textContent = "Bitte Kunden wählen."; return; }
    slaError.textContent = "";
    const { from, to } = computeRange();
    const previewEl = document.getElementById("sla-preview");
    previewEl.innerHTML = `<div class="skeleton-line"></div>`;
    try {
      const report = await api(`/api/sla?customerId=${customerId}&from=${from}&to=${to}`);
      previewEl.innerHTML = `<h3 style="margin-top:var(--space-4);">${escapeHtml(report.periodLabel)}</h3>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>Monitor</th><th class="num">Verfügbarkeit</th><th>Vorfälle</th></tr></thead><tbody>
        ${report.monitors.map((m) => `<tr><td>${escapeHtml(m.name)}</td><td class="num">${fmtPct(m.availabilityPercent)}</td><td>${m.incidents.length}</td></tr>`).join("")}
        </tbody></table></div>`;
    } catch (err) {
      previewEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      announceError(err.message);
    }
  });
}

// --- Boot ----------------------------------------------------------------------------------------
// Deep-Link vom Kundenstamm-Cockpit: #/monitors?customer=<lokale Kunden-ID> öffnet die Monitore
// direkt gefiltert auf diesen Kunden (siehe GET /api/internal/customers/:centralId/summary).
function applyDeepLinkFromHash() {
  const m = /^#\/monitors\?customer=(\d+)$/.exec(location.hash);
  if (!m) return;
  activeTab = "monitors";
  monitorsFilter.customerId = m[1];
}

(async function init() {
  applyDeepLinkFromHash();
  wireTabs();
  try {
    me = await api("/api/me");
    if (me.isAdmin) document.getElementById("admin-link")?.classList.remove("hidden");
  } catch {}
  render();
})();
