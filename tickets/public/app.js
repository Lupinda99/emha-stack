const view = document.getElementById("view");
let me = { username: "", name: "", email: "", isAdmin: false, emailAvailable: false };
let customersCache = [];
let usersCache = [];
let meta = { statuses: ["neu", "offen", "wartet_kunde", "geloest", "geschlossen"], priorities: ["niedrig", "normal", "hoch", "kritisch"], categories: ["Störung", "Anfrage", "Änderung", "Projekt"], pageSize: 50 };

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Die Formularfelder setzen Fremddaten aber in `value="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDate(ts) {
  return ts ? new Date(ts).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "—";
}
function fmtDay(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}
function fmtMinutes(min) {
  if (min == null) return "—";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
function fmtHours(min) {
  return (min / 60).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + " h";
}
function fmtRemaining(ms) {
  if (ms == null) return "—";
  const abs = Math.abs(ms);
  const h = Math.floor(abs / 3600000);
  const m = Math.floor((abs % 3600000) / 60000);
  const text = h >= 48 ? `${Math.floor(h / 24)} d` : h > 0 ? `${h} h ${m} min` : `${m} min`;
  return ms < 0 ? `−${text}` : text;
}
// Lokaler Kalendertag (nicht toISOString(): das wäre der UTC-Tag und kippt abends um einen Tag).
function localIsoDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function todayIso() {
  return localIsoDay(new Date());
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
const PLUS_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';
const PRINT_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>';
const DOWNLOAD_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';

// Masked-by-default field with reveal + copy — standing pattern for anything secret-shaped
// (form links with token), same markup/behavior as status/doku.
function maskedFieldHtml(id, value) {
  return `<div class="input-with-actions">
    <input id="${id}" type="password" class="mono" readonly value="${escapeHtml(value || "")}" aria-label="Meldeformular-Link">
    <button type="button" class="btn-icon reveal-btn" data-target="${id}" title="Anzeigen" aria-label="Anzeigen">${EYE_ICON}</button>
    <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren" aria-label="Kopieren">${COPY_ICON}</button>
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

// --- Beschriftungen und Etiketten ---------------------------------------------------------------
const STATUS_LABELS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" };
const STATUS_BADGE = { neu: "badge-info", offen: "badge-warn", wartet_kunde: "", geloest: "badge-ok", geschlossen: "" };
const STATUS_SIGN = { neu: "•", offen: "›", wartet_kunde: "…", geloest: "✓", geschlossen: "–" };
const PRIORITY_LABELS = { niedrig: "Niedrig", normal: "Normal", hoch: "Hoch", kritisch: "Kritisch" };
const PRIORITY_BADGE = { niedrig: "", normal: "", hoch: "badge-warn", kritisch: "badge-danger" };
const PRIORITY_SIGN = { niedrig: "↓", normal: "–", hoch: "↑", kritisch: "!!" };
const SLA_LABELS = { verletzt: "✕ SLA verletzt", bald_faellig: "! bald fällig", ok: "✓ im Rahmen", erfuellt: "✓ erfüllt" };
const SLA_BADGE = { verletzt: "badge-danger", bald_faellig: "badge-warn", ok: "badge-ok", erfuellt: "badge-ok" };
const SOURCE_LABELS = { intern: "intern", formular: "Meldeformular", email: "E-Mail" };
const KIND_LABELS = { stundenpaket: "Stundenpaket", flatrate: "Flatrate", einzelabrechnung: "Einzelabrechnung" };
const PERIOD_LABELS = { monat: "je Monat", quartal: "je Quartal", jahr: "je Jahr", einmalig: "einmalig" };
const RENEWAL_LABELS = { abgelaufen: "✕ abgelaufen", laeuft_ab: "! läuft bald ab", ok: "✓ gültig" };
const RENEWAL_CLASS = { abgelaufen: "status-fail", laeuft_ab: "status-warn", ok: "status-ok" };

function statusBadge(status) {
  return `<span class="badge ${STATUS_BADGE[status] || ""}">${STATUS_SIGN[status] || ""} ${STATUS_LABELS[status] || status}</span>`;
}
function priorityBadge(priority) {
  return `<span class="badge ${PRIORITY_BADGE[priority] || ""}">${PRIORITY_SIGN[priority] || ""} ${PRIORITY_LABELS[priority] || priority}</span>`;
}
function slaCell(t) {
  const s = t.sla;
  if (!s || !s.worst) return "—";
  if (t.status === "geloest" || t.status === "geschlossen") return `<span class="badge ${SLA_BADGE[s.worst]}">${SLA_LABELS[s.worst]}</span>`;
  const rest = fmtRemaining(s.remainingMs);
  return `<span class="badge ${SLA_BADGE[s.worst]}" title="${SLA_LABELS[s.worst]}">${s.worst === "verletzt" ? "✕" : s.worst === "bald_faellig" ? "!" : "✓"} ${rest}</span>`;
}
function userLabel(username) {
  if (!username) return "—";
  const u = usersCache.find((x) => x.username === username);
  return u && u.name ? u.name : username;
}
function customerName(id) {
  const c = customersCache.find((c) => c.id === id);
  return c ? c.name : "—";
}
function customerOptionsHtml(selected, { empty = "— Kunde wählen —" } = {}) {
  return `<option value="">${empty}</option>` + customersCache.map((c) => `<option value="${c.id}" ${String(selected) === String(c.id) ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("");
}
function userOptionsHtml(selected) {
  return `<option value="">— niemand —</option>` + usersCache.map((u) => `<option value="${escapeHtml(u.username)}" ${selected === u.username ? "selected" : ""}>${escapeHtml(u.name || u.username)}</option>`).join("");
}
function field(labelHtml, controlHtml, extra = "") {
  return `<div class="field">${labelHtml}${controlHtml}${extra}</div>`;
}
function quotaHtml(usage) {
  if (!usage) return "—";
  if (usage.percent == null) return `<span class="quota-text">${fmtHours(usage.minutesUsed)} verbraucht</span>`;
  const pct = Math.min(usage.percent, 100);
  const cls = usage.exceeded ? "is-over" : usage.percent >= 80 ? "is-warn" : "";
  const word = usage.exceeded ? "überschritten" : usage.percent >= 80 ? "fast aufgebraucht" : "verfügbar";
  return `<div class="quota" role="img" aria-label="${usage.percent} % des Kontingents verbraucht, ${word}">
    <div class="quota-bar"><div class="quota-fill ${cls}" style="width:${pct}%"></div></div>
    <span class="quota-text">${usage.percent.toLocaleString("de-DE")} % · ${fmtHours(usage.minutesUsed)} von ${fmtHours(usage.includedMinutes)} · ${word}</span>
  </div>`;
}

async function loadCustomers() {
  const data = await api("/api/customers");
  customersCache = data.customers;
  return customersCache;
}
async function loadUsers() {
  const data = await api("/api/users");
  usersCache = data.users;
  return usersCache;
}

// --- Dialoge ------------------------------------------------------------------------------------
let dialogSeq = 0;
function openDialog(html) {
  const opener = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "overlay";
  overlay.innerHTML = `<div class="dialog-card" role="dialog" aria-modal="true">${html}</div>`;
  const card = overlay.firstElementChild;
  const heading = card.querySelector("h2");
  if (heading) {
    heading.id = heading.id || `dialog-title-${++dialogSeq}`;
    card.setAttribute("aria-labelledby", heading.id);
  }
  // Schließen gibt den Fokus an das auslösende Element zurück (sofern es die Ansicht überlebt hat).
  const remove = overlay.remove.bind(overlay);
  overlay.remove = () => {
    remove();
    if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
  };
  overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); overlay.remove(); } });
  document.body.appendChild(overlay);
  const first = overlay.querySelector("input, select, textarea, button");
  if (first) first.focus();
  return overlay;
}
function confirmDialog(message, confirmLabel = "Löschen") {
  return new Promise((resolve) => {
    const overlay = openDialog(`
      <h2>Bestätigen</h2>
      <p>${escapeHtml(message)}</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="confirm-no">Abbrechen</button>
        <button type="button" class="btn btn-danger" id="confirm-yes">${escapeHtml(confirmLabel)}</button>
      </div>
    `);
    const finish = (result) => { overlay.remove(); resolve(result); };
    overlay.querySelector("#confirm-no").addEventListener("click", () => finish(false));
    overlay.querySelector("#confirm-yes").addEventListener("click", () => finish(true));
  });
}
function showFormError(overlay, message) {
  const el = overlay.querySelector(".form-error");
  if (el) { el.textContent = message; el.hidden = !message; }
}

// --- Routing (Hash) -----------------------------------------------------------------------------
const TABS = ["overview", "tickets", "customers", "contracts", "report"];
let activeTab = "overview";
let activeTicketId = null;

function parseHash() {
  const h = location.hash.replace(/^#\/?/, "");
  const [tab, id] = h.split("/");
  return { tab: TABS.includes(tab) ? tab : "overview", id: id ? Number(id) : null };
}
function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function syncTabAttrs() {
  document.querySelectorAll('[role="tablist"] [role="tab"]').forEach((btn) => {
    const selected = btn.dataset.tab === activeTab;
    btn.setAttribute("aria-selected", String(selected));
    btn.classList.toggle("active", selected);
    btn.tabIndex = selected ? 0 : -1;
  });
}
function wireTabs() {
  const tablist = document.querySelector('[role="tablist"]');
  wireTablist(tablist, (tab) => {
    navigate(`#/${tab.dataset.tab}`);
    document.getElementById(tab.id)?.focus();
  });
}

async function render() {
  const { tab, id } = parseHash();
  activeTab = tab;
  activeTicketId = tab === "tickets" ? id : null;
  syncTabAttrs();
  // Ein offener Dialog gehört zur vorigen Ansicht — beim Wechsel (auch per Zurück-Taste) schließen.
  document.querySelectorAll(".overlay").forEach((o) => o.remove());
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt …</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  try {
    if (tab === "overview") await renderOverview();
    else if (tab === "tickets" && activeTicketId) await renderTicketDetail(activeTicketId);
    else if (tab === "tickets") await renderTickets();
    else if (tab === "customers") await renderCustomers();
    else if (tab === "contracts") await renderContracts();
    else if (tab === "report") await renderReport();
  } catch (err) {
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}

function ticketTableHtml(tickets, { showCustomer = true } = {}) {
  return `<div class="table-wrap"><table class="data-table">
    <thead><tr><th>Nr.</th><th>Titel</th>${showCustomer ? "<th>Kunde</th>" : ""}<th>Status</th><th>Priorität</th><th>Zuständig</th><th>SLA-Rest</th><th>Aktualisiert</th></tr></thead>
    <tbody>${tickets
      .map(
        (t) => `<tr class="ticket-row" data-id="${t.id}" tabindex="0">
      <td class="ticket-number">${escapeHtml(t.label)}</td>
      <td class="title-cell" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</td>
      ${showCustomer ? `<td>${escapeHtml(t.customerName || "—")}</td>` : ""}
      <td>${statusBadge(t.status)}</td>
      <td>${priorityBadge(t.priority)}</td>
      <td>${escapeHtml(t.assigneeName || "—")}</td>
      <td>${slaCell(t)}</td>
      <td class="date-cell">${fmtDate(t.updatedAt)}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}
function wireTicketRows(scope) {
  scope.querySelectorAll(".ticket-row").forEach((row) => {
    const go = () => navigate(`#/tickets/${row.dataset.id}`);
    row.addEventListener("click", go);
    row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}

// --- Übersicht ----------------------------------------------------------------------------------
// Der Server kappt die Listen bei 50 Zeilen, die Zähler bleiben vollständig — das Suffix sagt es.
function listCap(total, list) {
  return total > list.length ? ` · erste ${list.length} angezeigt` : "";
}

async function renderOverview() {
  const [dash] = await Promise.all([api("/api/dashboard"), loadCustomers(), loadUsers()]);
  const total = Object.values(dash.byStatus).reduce((a, b) => a + b, 0);
  if (total === 0) {
    view.innerHTML = `<div class="empty-state">
      <h2>Noch keine Tickets</h2>
      <p>Der Service Desk nimmt Störungen und Anfragen der Kunden als Tickets auf, überwacht Reaktions- und Lösungszeiten und erfasst die Arbeitszeit für den Leistungsnachweis. Zuerst einen Kunden anlegen, dann das erste Ticket.</p>
      ${customersCache.length === 0 ? `<button type="button" class="btn btn-primary" id="empty-customer-btn">Ersten Kunden anlegen</button>` : `<button type="button" class="btn btn-primary" id="empty-ticket-btn">Erstes Ticket anlegen</button>`}
    </div>`;
    document.getElementById("empty-customer-btn")?.addEventListener("click", () => openCustomerDialog(null));
    document.getElementById("empty-ticket-btn")?.addEventListener("click", () => openTicketDialog());
    return;
  }
  const kpi = (label, value, cls, hash) => `<li><button type="button" class="kpi ${cls}" data-hash="${hash}"><span class="kpi-value">${value}</span><span class="kpi-label">${label}</span></button></li>`;
  view.innerHTML = `
    <ul class="kpi-grid" aria-label="Kennzahlen">
      ${kpi("Offen gesamt", dash.openTotal, "", "#/tickets")}
      ${kpi("Neu", dash.byStatus.neu, dash.byStatus.neu > 0 ? "is-warn" : "is-neutral", "#/tickets?status=neu")}
      ${kpi("In Arbeit", dash.byStatus.offen, "is-neutral", "#/tickets?status=offen")}
      ${kpi("Wartet auf Kunde", dash.byStatus.wartet_kunde, "is-neutral", "#/tickets?status=wartet_kunde")}
      ${kpi("SLA verletzt", dash.slaViolatedCount, dash.slaViolatedCount > 0 ? "is-danger" : "is-ok", "#/tickets")}
      ${kpi("SLA bald fällig", dash.slaSoonCount, dash.slaSoonCount > 0 ? "is-warn" : "is-ok", "#/tickets")}
      ${kpi("Nicht zugewiesen", dash.unassignedCount, dash.unassignedCount > 0 ? "is-warn" : "is-ok", "#/tickets")}
      ${kpi("Gelöst (7 Tage)", dash.resolvedLast7, "is-ok", "#/tickets?status=geloest")}
    </ul>
    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>SLA verletzt</h2><span class="muted">${dash.slaViolatedCount} Ticket(s)${listCap(dash.slaViolatedCount, dash.slaViolated)}</span></div>
      ${dash.slaViolated.length === 0 ? `<p class="muted">✓ Keine Frist überschritten.</p>` : ticketTableHtml(dash.slaViolated)}
    </section>
    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Mir zugewiesen</h2><span class="muted">${dash.mineCount} offen${listCap(dash.mineCount, dash.mine)}</span></div>
      ${dash.mine.length === 0 ? `<p class="muted">Keine offenen Tickets für ${escapeHtml(me.name || me.username || "mich")}.</p>` : ticketTableHtml(dash.mine)}
    </section>
    ${dash.overdue.length > 0 ? `<section class="card" style="margin-top:var(--space-5);"><div class="card-head"><h2>Fälligkeitsdatum überschritten</h2><span class="muted">${dash.overdueCount}${listCap(dash.overdueCount, dash.overdue)}</span></div>${ticketTableHtml(dash.overdue)}</section>` : ""}
  `;
  view.querySelectorAll(".kpi").forEach((b) => b.addEventListener("click", () => {
    const [hash, query] = b.dataset.hash.split("?");
    ticketFilter = { status: "", customerId: "", assignee: "", priority: "", q: "", sort: "updated", dir: "desc", page: 1 };
    if (query) ticketFilter.status = new URLSearchParams(query).get("status") || "";
    navigate(hash);
  }));
  wireTicketRows(view);
}

// --- Tickets ------------------------------------------------------------------------------------
let ticketFilter = { status: "", customerId: "", assignee: "", priority: "", q: "", sort: "updated", dir: "desc", page: 1 };

async function renderTickets() {
  await Promise.all([loadCustomers(), loadUsers()]);
  const params = new URLSearchParams();
  if (ticketFilter.status === "open") params.set("open", "1");
  else if (ticketFilter.status) params.set("status", ticketFilter.status);
  for (const k of ["customerId", "assignee", "priority", "q", "sort", "dir"]) if (ticketFilter[k]) params.set(k, ticketFilter[k]);
  params.set("page", ticketFilter.page);
  const data = await api(`/api/tickets?${params}`);

  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Tickets <span class="muted">(${data.total})</span></h2>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="new-ticket-btn">${PLUS_ICON} Ticket anlegen</button>
    </div>
    <form class="filter-bar" id="filter-form" aria-label="Filter">
      <label class="sr-only" for="f-status">Status</label>
      <select id="f-status"><option value="">Alle Status</option><option value="open" ${ticketFilter.status === "open" ? "selected" : ""}>Alle offenen</option>${meta.statuses.map((s) => `<option value="${s}" ${ticketFilter.status === s ? "selected" : ""}>${STATUS_LABELS[s]}</option>`).join("")}</select>
      <label class="sr-only" for="f-customer">Kunde</label>
      <select id="f-customer">${customerOptionsHtml(ticketFilter.customerId, { empty: "Alle Kunden" })}</select>
      <label class="sr-only" for="f-assignee">Zuständig</label>
      <select id="f-assignee"><option value="">Alle Zuständigen</option>${usersCache.map((u) => `<option value="${escapeHtml(u.username)}" ${ticketFilter.assignee === u.username ? "selected" : ""}>${escapeHtml(u.name || u.username)}</option>`).join("")}</select>
      <label class="sr-only" for="f-priority">Priorität</label>
      <select id="f-priority"><option value="">Alle Prioritäten</option>${meta.priorities.map((p) => `<option value="${p}" ${ticketFilter.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>
      <label class="sr-only" for="f-q">Suche</label>
      <input id="f-q" type="search" placeholder="Suche: Titel, Text, Melder, T-1001" value="${escapeHtml(ticketFilter.q)}">
      <label class="sr-only" for="f-sort">Sortierung</label>
      <select id="f-sort">
        ${[["updated", "Zuletzt aktualisiert"], ["created", "Anlage"], ["number", "Nummer"], ["priority", "Priorität"], ["due", "SLA-Fälligkeit"], ["customer", "Kunde"]].map(([v, l]) => `<option value="${v}" ${ticketFilter.sort === v ? "selected" : ""}>${l}</option>`).join("")}
      </select>
      <button type="button" class="btn btn-ghost btn-sm" id="f-dir" aria-label="Sortierrichtung umkehren">${ticketFilter.dir === "asc" ? "↑ aufsteigend" : "↓ absteigend"}</button>
      <button type="button" class="btn btn-ghost btn-sm" id="f-reset">Zurücksetzen</button>
    </form>
    <div id="tickets-body"></div>
  `;
  document.getElementById("new-ticket-btn").addEventListener("click", () => openTicketDialog());
  const apply = () => {
    ticketFilter = {
      status: document.getElementById("f-status").value,
      customerId: document.getElementById("f-customer").value,
      assignee: document.getElementById("f-assignee").value,
      priority: document.getElementById("f-priority").value,
      q: document.getElementById("f-q").value.trim(),
      sort: document.getElementById("f-sort").value,
      dir: ticketFilter.dir,
      page: 1,
    };
    renderTickets();
  };
  ["f-status", "f-customer", "f-assignee", "f-priority", "f-sort"].forEach((id) => document.getElementById(id).addEventListener("change", apply));
  document.getElementById("filter-form").addEventListener("submit", (e) => { e.preventDefault(); apply(); });
  let qTimer;
  document.getElementById("f-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(apply, 350); });
  document.getElementById("f-dir").addEventListener("click", () => { ticketFilter.dir = ticketFilter.dir === "asc" ? "desc" : "asc"; ticketFilter.page = 1; renderTickets(); });
  document.getElementById("f-reset").addEventListener("click", () => { ticketFilter = { status: "", customerId: "", assignee: "", priority: "", q: "", sort: "updated", dir: "desc", page: 1 }; renderTickets(); });

  const body = document.getElementById("tickets-body");
  if (data.tickets.length === 0) {
    const filtered = Object.entries(ticketFilter).some(([k, v]) => !["sort", "dir", "page"].includes(k) && v);
    body.innerHTML = `<div class="empty-state"><h2>${filtered ? "Keine Tickets für diesen Filter" : "Noch keine Tickets"}</h2><p>${filtered ? "Filter anpassen oder zurücksetzen." : "Ein Ticket hält eine Störung oder Anfrage eines Kunden fest, mit Priorität, SLA-Fristen, Kommentaren und Arbeitszeit."}</p>${filtered ? "" : `<button type="button" class="btn btn-primary" id="empty-new-ticket">Erstes Ticket anlegen</button>`}</div>`;
    document.getElementById("empty-new-ticket")?.addEventListener("click", () => openTicketDialog());
    return;
  }
  const pager = data.pages > 1
    ? `<div class="toolbar" style="margin-top:var(--space-3);"><span class="muted">Seite ${data.page} von ${data.pages}</span><span class="spacer"></span>
        <button type="button" class="btn btn-ghost btn-sm" id="pg-prev" ${data.page <= 1 ? "disabled" : ""}>← Zurück</button>
        <button type="button" class="btn btn-ghost btn-sm" id="pg-next" ${data.page >= data.pages ? "disabled" : ""}>Weiter →</button></div>`
    : "";
  body.innerHTML = ticketTableHtml(data.tickets) + pager;
  wireTicketRows(body);
  document.getElementById("pg-prev")?.addEventListener("click", () => { ticketFilter.page -= 1; renderTickets(); });
  document.getElementById("pg-next")?.addEventListener("click", () => { ticketFilter.page += 1; renderTickets(); });
}

async function openTicketDialog(existing) {
  await Promise.all([loadCustomers(), loadUsers()]);
  if (customersCache.length === 0) {
    const overlay = openDialog(`<h2>Zuerst einen Kunden anlegen</h2><p>Jedes Ticket gehört zu einem Kunden. Es gibt noch keinen.</p><div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="button" class="btn btn-primary" id="dlg-customer">Kunden anlegen</button></div>`);
    overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
    overlay.querySelector("#dlg-customer").addEventListener("click", () => { overlay.remove(); openCustomerDialog(null); });
    return;
  }
  const t = existing || {};
  const overlay = openDialog(`
    <h2>${existing ? "Ticket bearbeiten" : "Ticket anlegen"}</h2>
    <form id="ticket-form" class="stack">
      ${field(`<label for="tf-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="tf-customer" required>${customerOptionsHtml(t.customerId)}</select>`)}
      ${field(`<label for="tf-contract">Vertrag</label>`, `<select id="tf-contract"><option value="">— automatisch (erster aktiver Vertrag) —</option></select>`, `<span class="hint">Bestimmt SLA-Fristen und Kontingent.</span>`)}
      ${field(`<label for="tf-title">Titel <span aria-hidden="true">*</span></label>`, `<input id="tf-title" required maxlength="200" value="${escapeHtml(t.title || "")}" placeholder="Kurz: was ist das Problem?">`)}
      ${field(`<label for="tf-description">Beschreibung</label>`, `<textarea id="tf-description" rows="5" maxlength="20000">${escapeHtml(t.description || "")}</textarea>`)}
      <div class="field-row">
        ${existing ? "" : field(`<label for="tf-priority">Priorität</label>`, `<select id="tf-priority">${meta.priorities.map((p) => `<option value="${p}" ${(t.priority || "normal") === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
        ${field(`<label for="tf-category">Kategorie</label>`, `<input id="tf-category" list="tf-categories" maxlength="60" value="${escapeHtml(t.category || "")}" placeholder="Störung"><datalist id="tf-categories">${meta.categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>`)}
      </div>
      ${existing ? "" : field(`<label for="tf-assignee">Zuständig</label>`, `<select id="tf-assignee">${userOptionsHtml(t.assignee || "")}</select>`)}
      <div class="field-row">
        ${field(`<label for="tf-reporter">Melder (Name)</label>`, `<input id="tf-reporter" maxlength="200" value="${escapeHtml(t.reporterName || "")}">`)}
        ${field(`<label for="tf-reporter-email">Melder (E-Mail)</label>`, `<input id="tf-reporter-email" type="email" maxlength="254" value="${escapeHtml(t.reporterEmail || "")}">`)}
      </div>
      ${field(`<label for="tf-due">Fälligkeitsdatum (optional)</label>`, `<input id="tf-due" type="date" value="${t.dueAt ? localIsoDay(new Date(t.dueAt)) : ""}">`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Ticket anlegen"}</button>
      </div>
    </form>
  `);
  const customerSel = overlay.querySelector("#tf-customer");
  const contractSel = overlay.querySelector("#tf-contract");
  async function loadContractOptions() {
    const cid = customerSel.value;
    contractSel.innerHTML = `<option value="">— automatisch (erster aktiver Vertrag) —</option>`;
    if (!cid) return;
    try {
      const data = await api(`/api/contracts?customerId=${cid}`);
      for (const c of data.contracts) {
        const opt = document.createElement("option");
        opt.value = c.id;
        opt.textContent = `${c.name} (${KIND_LABELS[c.kind]}${c.active ? "" : ", inaktiv"})`;
        if (String(t.contractId) === String(c.id)) opt.selected = true;
        contractSel.appendChild(opt);
      }
    } catch {}
  }
  customerSel.addEventListener("change", loadContractOptions);
  await loadContractOptions();
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#ticket-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const dueVal = overlay.querySelector("#tf-due").value;
    const body = {
      customerId: customerSel.value,
      contractId: contractSel.value || null,
      title: overlay.querySelector("#tf-title").value,
      description: overlay.querySelector("#tf-description").value,
      category: overlay.querySelector("#tf-category").value,
      reporterName: overlay.querySelector("#tf-reporter").value,
      reporterEmail: overlay.querySelector("#tf-reporter-email").value,
      dueAt: dueVal ? new Date(dueVal + "T17:00:00").getTime() : null,
    };
    if (!existing) {
      body.priority = overlay.querySelector("#tf-priority").value;
      body.assignee = overlay.querySelector("#tf-assignee").value;
    }
    try {
      if (existing) {
        await api(`/api/tickets/${existing.id}`, { method: "PUT", body });
        overlay.remove();
        render();
      } else {
        const r = await api("/api/tickets", { method: "POST", body });
        overlay.remove();
        navigate(`#/tickets/${r.id}`);
      }
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

// --- Ticketdetail -------------------------------------------------------------------------------
async function renderTicketDetail(id) {
  await Promise.all([loadCustomers(), loadUsers()]);
  let t;
  try {
    t = await api(`/api/tickets/${id}`);
  } catch (err) {
    view.innerHTML = `<div class="empty-state"><h2>Ticket nicht gefunden</h2><p>${escapeHtml(err.message)}</p><a class="btn btn-ghost" href="#/tickets">Zur Ticketliste</a></div>`;
    return;
  }
  const isClosed = t.status === "geloest" || t.status === "geschlossen";
  const slaRow = (label, s) => {
    if (!s || !s.dueAt) return "";
    return `<div><dt>${label}</dt><dd><span class="badge ${SLA_BADGE[s.state] || ""}">${SLA_LABELS[s.state] || "—"}</span> <span class="muted">bis ${fmtDate(s.dueAt)}${s.doneAt ? `, erledigt ${fmtDate(s.doneAt)}` : ""}</span></dd></div>`;
  };
  const eventText = (e) => {
    const p = e.payload || {};
    if (e.kind === "created") return `Ticket angelegt (${SOURCE_LABELS[p.source] || p.source || "intern"}, Priorität ${PRIORITY_LABELS[p.priority] || p.priority || "—"})`;
    if (e.kind === "status") return `Status ${STATUS_LABELS[p.from] || p.from || "—"} → ${STATUS_LABELS[p.to] || p.to}${p.auto ? " (automatisch)" : ""}`;
    if (e.kind === "assignee") return `Zuständig: ${userLabel(p.from)} → ${userLabel(p.to)}`;
    if (e.kind === "priority") return `Priorität ${PRIORITY_LABELS[p.from] || p.from} → ${PRIORITY_LABELS[p.to] || p.to}`;
    return e.kind;
  };
  view.innerHTML = `
    <div class="view-header no-print">
      <p class="crumb"><a href="#/tickets">Tickets</a> / ${escapeHtml(t.label)}</p>
    </div>
    <div class="ticket-head">
      <span class="ticket-number">${escapeHtml(t.label)}</span>
      <h2>${escapeHtml(t.title)}</h2>
      ${statusBadge(t.status)} ${priorityBadge(t.priority)}
      <span class="spacer"></span>
      <button type="button" class="btn btn-ghost btn-sm no-print" id="edit-ticket-btn">Bearbeiten</button>
    </div>
    <div class="ticket-layout">
      <div class="stack">
        <section class="card">
          <h3>Beschreibung</h3>
          <p class="ticket-description">${t.description ? escapeHtml(t.description) : '<span class="muted">Keine Beschreibung.</span>'}</p>
        </section>
        <section class="card">
          <div class="card-head"><h3>Status</h3></div>
          <div class="status-actions no-print" role="group" aria-label="Status setzen">
            ${meta.statuses.map((s) => `<button type="button" class="btn ${s === t.status ? "btn-primary" : "btn-ghost"} btn-sm status-btn" data-status="${s}" aria-pressed="${s === t.status}" ${s === t.status ? "disabled" : ""}>${STATUS_SIGN[s]} ${STATUS_LABELS[s]}</button>`).join("")}
          </div>
          <div class="field-row" style="margin-top:var(--space-3);">
            ${field(`<label for="td-assignee">Zuständig</label>`, `<select id="td-assignee">${userOptionsHtml(t.assignee || "")}</select>`)}
            ${field(`<label for="td-priority">Priorität</label>`, `<select id="td-priority">${meta.priorities.map((p) => `<option value="${p}" ${t.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
          </div>
          <p class="field-error" id="status-error" hidden></p>
        </section>
        <section class="card">
          <div class="card-head"><h3>Kommentare</h3><span class="muted">${t.comments.length}</span></div>
          <div class="stack stack-sm" id="comments-list">
            ${t.comments.length === 0 ? `<p class="muted">Noch keine Kommentare.</p>` : t.comments.map((c) => `<div class="comment ${c.internal ? "is-internal" : ""}">
              <div class="comment-meta"><strong>${escapeHtml(c.authorName)}</strong><span>${fmtDate(c.createdAt)}</span>${c.internal ? `<span class="badge">intern</span>` : `<span class="badge badge-info">öffentlich</span>`}</div>
              <div class="comment-body">${escapeHtml(c.body)}</div>
            </div>`).join("")}
          </div>
          <form id="comment-form" class="stack no-print" style="margin-top:var(--space-4);">
            ${field(`<label for="cf-body">Neuer Kommentar</label>`, `<textarea id="cf-body" rows="3" maxlength="20000" required placeholder="Antwort an den Melder oder interne Notiz"></textarea>`, `<span class="hint">Strg+Enter sendet.</span>`)}
            <div class="toolbar">
              <label style="display:flex;gap:8px;align-items:center;font-size:var(--fs-sm)"><input type="checkbox" id="cf-internal"> Interne Notiz (zählt nicht als Reaktion)</label>
              <span class="spacer"></span>
              <button type="submit" class="btn btn-primary btn-sm">Kommentar speichern</button>
            </div>
            <p class="field-error form-error" hidden></p>
          </form>
        </section>
        <section class="card">
          <div class="card-head"><h3>Arbeitszeit</h3><span class="muted">${fmtMinutes(t.totalMinutes)} gesamt · ${fmtMinutes(t.billableMinutes)} abrechenbar</span></div>
          ${t.timeEntries.length === 0 ? `<p class="muted">Noch keine Zeit erfasst.</p>` : `<div class="table-wrap"><table class="data-table">
            <thead><tr><th>Datum</th><th>Mitarbeiter</th><th>Beschreibung</th><th class="num">Minuten</th><th>Abrechenbar</th><th class="no-print"></th></tr></thead>
            <tbody>${t.timeEntries.map((e) => `<tr><td>${fmtDay(e.workedOn)}</td><td>${escapeHtml(e.authorName)}</td><td>${escapeHtml(e.description || "—")}</td><td class="num">${e.minutes}</td><td>${e.billable ? "✓ ja" : "– nein"}</td><td class="no-print">${e.author === me.username || me.isAdmin ? `<button type="button" class="btn btn-ghost btn-sm time-delete-btn" data-id="${e.id}">Löschen</button>` : ""}</td></tr>`).join("")}</tbody>
          </table></div>`}
          <form id="time-form" class="no-print" style="margin-top:var(--space-4);">
            <div class="field-row">
              ${field(`<label for="tm-minutes">Minuten <span aria-hidden="true">*</span></label>`, `<input id="tm-minutes" type="number" min="1" max="1440" step="1" required placeholder="30">`)}
              ${field(`<label for="tm-date">Datum</label>`, `<input id="tm-date" type="date" value="${todayIso()}">`)}
            </div>
            ${field(`<label for="tm-desc">Beschreibung</label>`, `<input id="tm-desc" maxlength="200" placeholder="Fernwartung, Vor-Ort-Termin …">`)}
            <div class="toolbar" style="margin-top:var(--space-3);">
              <label style="display:flex;gap:8px;align-items:center;font-size:var(--fs-sm)"><input type="checkbox" id="tm-billable" checked> Abrechenbar</label>
              <span class="spacer"></span>
              <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Zeit erfassen</button>
            </div>
            <p class="field-error form-error" hidden></p>
          </form>
        </section>
      </div>
      <aside class="stack">
        <section class="card card-sm">
          <h3>Fakten</h3>
          <dl class="facts">
            <div><dt>Kunde</dt><dd><a href="#/customers">${escapeHtml(t.customerName || "—")}</a></dd></div>
            <div><dt>Vertrag</dt><dd>${t.contract ? `${escapeHtml(t.contract.name)} <span class="muted">(${KIND_LABELS[t.contract.kind]})</span>` : '<span class="is-empty">kein Vertrag, Standard-SLA</span>'}</dd></div>
            ${t.contract && t.contract.usage ? `<div><dt>Kontingent</dt><dd>${quotaHtml(t.contract.usage)}</dd></div>` : ""}
            <div><dt>Kategorie</dt><dd>${t.category ? escapeHtml(t.category) : '<span class="is-empty">—</span>'}</dd></div>
            <div><dt>Quelle</dt><dd>${escapeHtml(SOURCE_LABELS[t.source] || t.source)}</dd></div>
            <div><dt>Melder</dt><dd>${t.reporterName ? escapeHtml(t.reporterName) : '<span class="is-empty">—</span>'}${t.reporterEmail ? `<br><a href="mailto:${escapeHtml(t.reporterEmail)}">${escapeHtml(t.reporterEmail)}</a>` : ""}</dd></div>
            <div><dt>Angelegt</dt><dd>${fmtDate(t.createdAt)}${t.createdBy ? ` <span class="muted">von ${escapeHtml(userLabel(t.createdBy))}</span>` : ""}</dd></div>
            <div><dt>Aktualisiert</dt><dd>${fmtDate(t.updatedAt)}</dd></div>
            ${t.dueAt ? `<div><dt>Fällig</dt><dd class="${t.dueAt < Date.now() && !isClosed ? "status-fail" : ""}">${fmtDate(t.dueAt)}${t.dueAt < Date.now() && !isClosed ? " (überschritten)" : ""}</dd></div>` : ""}
            ${t.resolvedAt ? `<div><dt>Gelöst</dt><dd>${fmtDate(t.resolvedAt)}</dd></div>` : ""}
            ${t.closedAt ? `<div><dt>Geschlossen</dt><dd>${fmtDate(t.closedAt)}</dd></div>` : ""}
          </dl>
        </section>
        <section class="card card-sm">
          <h3>SLA</h3>
          <dl class="facts">
            ${slaRow(`Reaktion (${t.slaHours.responseHours} h)`, t.sla.response)}
            ${slaRow(`Lösung (${t.slaHours.resolveHours} h)`, t.sla.resolve)}
            ${t.firstResponseAt ? `<div><dt>Erste Antwort</dt><dd>${fmtDate(t.firstResponseAt)}</dd></div>` : `<div><dt>Erste Antwort</dt><dd class="is-empty">noch keine öffentliche Antwort</dd></div>`}
          </dl>
        </section>
        <section class="card card-sm">
          <h3>Verlauf</h3>
          <ul class="timeline">${t.events.map((e) => `<li><span class="when">${fmtDate(e.createdAt)}</span><span>${escapeHtml(eventText(e))}${e.actorName ? ` <span class="muted">· ${escapeHtml(e.actorName)}</span>` : ""}</span></li>`).join("")}</ul>
        </section>
      </aside>
    </div>
  `;

  const statusError = document.getElementById("status-error");
  async function patch(body) {
    statusError.hidden = true;
    try {
      await api(`/api/tickets/${t.id}`, { method: "PATCH", body });
      render();
    } catch (err) {
      statusError.textContent = err.message;
      statusError.hidden = false;
    }
  }
  view.querySelectorAll(".status-btn").forEach((b) => b.addEventListener("click", () => patch({ status: b.dataset.status })));
  document.getElementById("td-assignee").addEventListener("change", (e) => patch({ assignee: e.target.value }));
  document.getElementById("td-priority").addEventListener("change", (e) => patch({ priority: e.target.value }));
  document.getElementById("edit-ticket-btn").addEventListener("click", () => openTicketDialog(t));

  const commentForm = document.getElementById("comment-form");
  const submitComment = async () => {
    const body = document.getElementById("cf-body").value.trim();
    if (!body) { showFormError(commentForm, "Kommentartext erforderlich."); return; }
    try {
      await api(`/api/tickets/${t.id}/comments`, { method: "POST", body: { body, internal: document.getElementById("cf-internal").checked } });
      render();
    } catch (err) {
      showFormError(commentForm, err.message);
    }
  };
  commentForm.addEventListener("submit", (e) => { e.preventDefault(); submitComment(); });
  document.getElementById("cf-body").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitComment(); } });

  const timeForm = document.getElementById("time-form");
  timeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const minutes = Number(document.getElementById("tm-minutes").value);
    if (!Number.isInteger(minutes) || minutes <= 0) { showFormError(timeForm, "Minuten müssen eine ganze Zahl ab 1 sein."); return; }
    try {
      await api(`/api/tickets/${t.id}/time`, { method: "POST", body: { minutes, billable: document.getElementById("tm-billable").checked, description: document.getElementById("tm-desc").value, workedOn: document.getElementById("tm-date").value || null } });
      render();
    } catch (err) {
      showFormError(timeForm, err.message);
    }
  });
  view.querySelectorAll(".time-delete-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Zeiteintrag wirklich löschen?"))) return;
    try {
      await api(`/api/time-entries/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      showFormError(timeForm, err.message);
    }
  }));
}

// --- Kunden -------------------------------------------------------------------------------------
async function renderCustomers() {
  await loadCustomers();
  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Kunden <span class="muted">(${customersCache.length})</span></h2>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="new-customer-btn">${PLUS_ICON} Kunde anlegen</button>
    </div>
    <div id="customers-body"></div>
  `;
  document.getElementById("new-customer-btn").addEventListener("click", () => openCustomerDialog(null));
  const body = document.getElementById("customers-body");
  if (customersCache.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Ein Kunde bündelt Tickets, Verträge und den Leistungsnachweis. Jeder Kunde kann ein eigenes Meldeformular bekommen.</p><button type="button" class="btn btn-primary" id="empty-new-customer">Ersten Kunden anlegen</button></div>`;
    document.getElementById("empty-new-customer").addEventListener("click", () => openCustomerDialog(null));
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <thead><tr><th>Name</th><th>Kontakt</th><th class="num">Offene Tickets</th><th class="num">Aktive Verträge</th><th>Meldeformular</th><th></th></tr></thead>
    <tbody>${customersCache.map((c) => `<tr>
      <td><strong>${escapeHtml(c.name)}</strong>${c.notes ? `<br><span class="muted" style="font-size:var(--fs-xs)">${escapeHtml(c.notes.slice(0, 80))}${c.notes.length > 80 ? "…" : ""}</span>` : ""}</td>
      <td>${c.contactName ? escapeHtml(c.contactName) : "—"}${c.contactEmail ? `<br><a href="mailto:${escapeHtml(c.contactEmail)}">${escapeHtml(c.contactEmail)}</a>` : ""}</td>
      <td class="num">${c.openTickets}</td>
      <td class="num">${c.activeContracts}</td>
      <td>${c.formEnabled ? `<span class="status-ok">✓ aktiv</span>` : `<span class="status-unknown">– aus</span>`}</td>
      <td><div class="cluster"><button type="button" class="btn btn-ghost btn-sm customer-edit-btn" data-id="${c.id}">Bearbeiten</button><button type="button" class="btn btn-ghost btn-sm customer-form-btn" data-id="${c.id}">Meldeformular</button>${me.isAdmin ? `<button type="button" class="btn btn-danger btn-sm customer-delete-btn" data-id="${c.id}">Löschen</button>` : ""}</div></td>
    </tr>`).join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".customer-edit-btn").forEach((b) => b.addEventListener("click", () => openCustomerDialog(customersCache.find((c) => c.id === Number(b.dataset.id)))));
  body.querySelectorAll(".customer-form-btn").forEach((b) => b.addEventListener("click", () => openFormTokenDialog(Number(b.dataset.id))));
  body.querySelectorAll(".customer-delete-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Kunden wirklich löschen? Das geht nur ohne Tickets; Verträge werden mitgelöscht."))) return;
    try {
      await api(`/api/customers/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      view.querySelector("#customers-body").insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  }));
}

function openCustomerDialog(existing) {
  const c = existing || {};
  const overlay = openDialog(`
    <h2>${existing ? "Kunde bearbeiten" : "Kunde anlegen"}</h2>
    <form id="customer-form" class="stack">
      ${field(`<label for="cu-name">Name <span aria-hidden="true">*</span></label>`, `<input id="cu-name" required maxlength="120" value="${escapeHtml(c.name || "")}" placeholder="Kunde Beispiel GmbH">`)}
      <div class="field-row">
        ${field(`<label for="cu-contact">Ansprechpartner</label>`, `<input id="cu-contact" maxlength="200" value="${escapeHtml(c.contactName || "")}">`)}
        ${field(`<label for="cu-email">E-Mail</label>`, `<input id="cu-email" type="email" maxlength="254" value="${escapeHtml(c.contactEmail || "")}">`)}
      </div>
      ${field(`<label for="cu-notes">Notizen</label>`, `<textarea id="cu-notes" rows="3" maxlength="5000">${escapeHtml(c.notes || "")}</textarea>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Kunde anlegen"}</button>
      </div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#customer-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { name: overlay.querySelector("#cu-name").value, contactName: overlay.querySelector("#cu-contact").value, contactEmail: overlay.querySelector("#cu-email").value, notes: overlay.querySelector("#cu-notes").value };
    try {
      if (existing) await api(`/api/customers/${existing.id}`, { method: "PUT", body });
      else await api("/api/customers", { method: "POST", body });
      overlay.remove();
      if (activeTab === "customers") render();
      else navigate("#/customers");
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

async function openFormTokenDialog(customerId) {
  let c = await api(`/api/customers/${customerId}`);
  const overlay = openDialog(`<h2>Meldeformular: ${escapeHtml(c.name)}</h2><div id="ft-body"></div>`);
  function renderBody() {
    const body = overlay.querySelector("#ft-body");
    body.innerHTML = `
      <p class="muted">Über diesen Link melden Mitarbeiter des Kunden Störungen ohne Anmeldung. Der Link enthält ein Geheimnis — nur an den Kunden weitergeben.</p>
      <div class="facts" style="margin:var(--space-3) 0;"><div><dt>Zustand</dt><dd>${c.formEnabled ? `<span class="status-ok">✓ aktiv</span>` : `<span class="status-unknown">– deaktiviert</span>`}</dd></div></div>
      ${c.formEnabled ? field(`<label for="ft-url">Formular-Link</label>`, maskedFieldHtml("ft-url", c.formUrl)) : ""}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-close">Schließen</button>
        ${c.formEnabled ? `<button type="button" class="btn btn-ghost" id="ft-rotate">Link erneuern</button><button type="button" class="btn btn-danger" id="ft-disable">Deaktivieren</button>` : `<button type="button" class="btn btn-primary" id="ft-enable">Aktivieren</button>`}
      </div>`;
    wireMaskedFields(body);
    body.querySelector("#dlg-close").addEventListener("click", () => { overlay.remove(); if (activeTab === "customers") render(); });
    const act = async (action) => {
      try {
        c = { ...c, ...(await api(`/api/customers/${customerId}/form-token`, { method: "POST", body: { action } })) };
        renderBody();
      } catch (err) {
        showFormError(overlay, err.message);
      }
    };
    body.querySelector("#ft-enable")?.addEventListener("click", () => act("enable"));
    body.querySelector("#ft-disable")?.addEventListener("click", async () => { if (await confirmDialog("Meldeformular deaktivieren? Der bisherige Link funktioniert dann nicht mehr.", "Deaktivieren")) act("disable"); });
    body.querySelector("#ft-rotate")?.addEventListener("click", async () => { if (await confirmDialog("Link erneuern? Der bisherige Link wird sofort ungültig.", "Erneuern")) act("rotate"); });
  }
  renderBody();
}

// --- Verträge -----------------------------------------------------------------------------------
let contractFilter = { customerId: "" };

async function renderContracts() {
  await loadCustomers();
  const data = await api(`/api/contracts${contractFilter.customerId ? `?customerId=${contractFilter.customerId}` : ""}`);
  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Verträge <span class="muted">(${data.contracts.length})</span></h2>
      <label class="sr-only" for="cf-customer">Kunde</label>
      <select id="cf-customer" style="max-width:220px;">${customerOptionsHtml(contractFilter.customerId, { empty: "Alle Kunden" })}</select>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="new-contract-btn">${PLUS_ICON} Vertrag anlegen</button>
    </div>
    <div id="contracts-body"></div>
  `;
  document.getElementById("cf-customer").addEventListener("change", (e) => { contractFilter.customerId = e.target.value; renderContracts(); });
  document.getElementById("new-contract-btn").addEventListener("click", () => openContractDialog(null));
  const body = document.getElementById("contracts-body");
  if (data.contracts.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Noch keine Verträge</h2><p>Ein Vertrag legt fest, wie Arbeitszeit abgerechnet wird (Stundenpaket, Flatrate, Einzelabrechnung) und welche SLA-Fristen für Tickets des Kunden gelten.</p><button type="button" class="btn btn-primary" id="empty-new-contract">Ersten Vertrag anlegen</button></div>`;
    document.getElementById("empty-new-contract").addEventListener("click", () => openContractDialog(null));
    return;
  }
  const byCustomer = new Map();
  for (const c of data.contracts) {
    if (!byCustomer.has(c.customerId)) byCustomer.set(c.customerId, []);
    byCustomer.get(c.customerId).push(c);
  }
  body.innerHTML = [...byCustomer.entries()].map(([cid, list]) => `
    <section class="card" style="margin-bottom:var(--space-4);">
      <h3>${escapeHtml(customerName(cid))}</h3>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Vertrag</th><th>Art</th><th>Periode</th><th>Kontingent (laufende Periode)</th><th>Ablauf</th><th>Zustand</th><th></th></tr></thead>
        <tbody>${list.map((c) => `<tr>
          <td><strong>${escapeHtml(c.name)}</strong>${c.hourlyRate ? `<br><span class="muted" style="font-size:var(--fs-xs)">${c.hourlyRate.toLocaleString("de-DE")} €/h</span>` : ""}</td>
          <td>${KIND_LABELS[c.kind]}${c.hoursIncluded ? ` · ${c.hoursIncluded.toLocaleString("de-DE")} h` : ""}</td>
          <td>${PERIOD_LABELS[c.period]}${c.usage && c.usage.window ? `<br><span class="muted" style="font-size:var(--fs-xs)">${fmtDay(c.usage.window.start)}${c.usage.window.end ? ` – ${fmtDay(c.usage.window.end)}` : " – offen"}</span>` : ""}</td>
          <td>${quotaHtml(c.usage)}</td>
          <td>${c.renewsAt ? `${fmtDay(c.renewsAt)}<br><span class="${RENEWAL_CLASS[c.renewalState] || ""}">${RENEWAL_LABELS[c.renewalState] || ""}</span>` : '<span class="muted">unbefristet</span>'}</td>
          <td>${c.active ? `<span class="status-ok">✓ aktiv</span>` : `<span class="status-unknown">– inaktiv</span>`}</td>
          <td><div class="cluster"><button type="button" class="btn btn-ghost btn-sm contract-edit-btn" data-id="${c.id}">Bearbeiten</button>${me.isAdmin ? `<button type="button" class="btn btn-danger btn-sm contract-delete-btn" data-id="${c.id}">Löschen</button>` : ""}</div></td>
        </tr>`).join("")}</tbody>
      </table></div>
    </section>`).join("");
  body.querySelectorAll(".contract-edit-btn").forEach((b) => b.addEventListener("click", () => openContractDialog(data.contracts.find((c) => c.id === Number(b.dataset.id)))));
  body.querySelectorAll(".contract-delete-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Vertrag wirklich löschen? Tickets und Zeiteinträge verlieren die Vertragszuordnung."))) return;
    try {
      await api(`/api/contracts/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      body.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  }));
}

function openContractDialog(existing) {
  const c = existing || {};
  const slaInputs = (prefix, values) => `<div class="field-row">${meta.priorities.map((p) => field(`<label for="${prefix}-${p}">${PRIORITY_LABELS[p]}</label>`, `<input id="${prefix}-${p}" type="number" min="0.25" step="0.25" value="${values && values[p] != null ? values[p] : ""}" placeholder="Std.">`)).join("")}</div>`;
  const overlay = openDialog(`
    <h2>${existing ? "Vertrag bearbeiten" : "Vertrag anlegen"}</h2>
    <form id="contract-form" class="stack">
      ${existing ? `<p class="muted">Kunde: <strong>${escapeHtml(customerName(c.customerId))}</strong></p>` : field(`<label for="co-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="co-customer" required>${customerOptionsHtml("")}</select>`)}
      ${field(`<label for="co-name">Bezeichnung <span aria-hidden="true">*</span></label>`, `<input id="co-name" required maxlength="120" value="${escapeHtml(c.name || "")}" placeholder="Wartung Basis 10 h">`)}
      <div class="field-row">
        ${field(`<label for="co-kind">Art</label>`, `<select id="co-kind">${Object.entries(KIND_LABELS).map(([v, l]) => `<option value="${v}" ${(c.kind || "stundenpaket") === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field(`<label for="co-hours">Enthaltene Stunden</label>`, `<input id="co-hours" type="number" min="0" step="0.5" value="${c.hoursIncluded ?? ""}" placeholder="10">`, `<span class="hint">Pflicht beim Stundenpaket.</span>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="co-period">Periode</label>`, `<select id="co-period">${Object.entries(PERIOD_LABELS).map(([v, l]) => `<option value="${v}" ${(c.period || "monat") === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field(`<label for="co-start">Periodenbeginn <span aria-hidden="true">*</span></label>`, `<input id="co-start" type="date" required value="${c.periodStart || todayIso().slice(0, 8) + "01"}">`)}
      </div>
      <div class="field-row">
        ${field(`<label for="co-renews">Ablaufdatum</label>`, `<input id="co-renews" type="date" value="${c.renewsAt || ""}">`)}
        ${field(`<label for="co-rate">Stundensatz (€)</label>`, `<input id="co-rate" type="number" min="0" step="0.01" value="${c.hourlyRate ?? ""}" placeholder="95">`)}
      </div>
      <fieldset class="field-group"><legend>Reaktionszeit in Stunden (leer = Standard 1 / 4 / 8 / 24)</legend>${slaInputs("co-resp", c.slaResponseHours)}</fieldset>
      <fieldset class="field-group"><legend>Lösungszeit in Stunden (leer = Standard 8 / 24 / 72 / 168)</legend>${slaInputs("co-res", c.slaResolveHours)}</fieldset>
      ${field(`<label for="co-notes">Notizen</label>`, `<textarea id="co-notes" rows="2" maxlength="5000">${escapeHtml(c.notes || "")}</textarea>`)}
      <label style="display:flex;gap:8px;align-items:center;font-size:var(--fs-sm)"><input type="checkbox" id="co-active" ${c.active === false ? "" : "checked"}> Aktiv</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Vertrag anlegen"}</button>
      </div>
    </form>
  `);
  overlay.querySelector(".dialog-card").style.maxWidth = "640px";
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  const slaValues = (prefix) => {
    const out = {};
    for (const p of meta.priorities) {
      const v = overlay.querySelector(`#${prefix}-${p}`).value;
      if (v !== "") out[p] = Number(v);
    }
    return Object.keys(out).length ? out : null;
  };
  overlay.querySelector("#contract-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      customerId: existing ? c.customerId : overlay.querySelector("#co-customer").value,
      name: overlay.querySelector("#co-name").value,
      kind: overlay.querySelector("#co-kind").value,
      hoursIncluded: overlay.querySelector("#co-hours").value,
      period: overlay.querySelector("#co-period").value,
      periodStart: overlay.querySelector("#co-start").value,
      renewsAt: overlay.querySelector("#co-renews").value,
      hourlyRate: overlay.querySelector("#co-rate").value,
      slaResponseHours: slaValues("co-resp"),
      slaResolveHours: slaValues("co-res"),
      notes: overlay.querySelector("#co-notes").value,
      active: overlay.querySelector("#co-active").checked,
    };
    try {
      if (existing) await api(`/api/contracts/${existing.id}`, { method: "PUT", body });
      else await api("/api/contracts", { method: "POST", body });
      overlay.remove();
      if (activeTab === "contracts") render();
      else navigate("#/contracts");
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

// --- Leistungsnachweis --------------------------------------------------------------------------
let reportState = { customerId: "", from: "", to: "" };

async function renderReport() {
  await loadCustomers();
  const today = todayIso();
  if (!reportState.from) reportState.from = today.slice(0, 8) + "01";
  if (!reportState.to) reportState.to = today;
  view.innerHTML = `
    <form class="card report-form" id="report-form">
      <h2>Leistungsnachweis</h2>
      <p class="muted">Alle erfassten Arbeitszeiten eines Kunden im Zeitraum, je Ticket summiert, mit Kontingentstand.</p>
      <div class="field-row">
        ${field(`<label for="rp-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="rp-customer" required>${customerOptionsHtml(reportState.customerId)}</select>`)}
        ${field(`<label for="rp-from">Von</label>`, `<input id="rp-from" type="date" required value="${reportState.from}">`)}
        ${field(`<label for="rp-to">Bis</label>`, `<input id="rp-to" type="date" required value="${reportState.to}">`)}
      </div>
      <p class="field-error form-error" hidden></p>
      <div class="actions" style="justify-content:flex-start;">
        <button type="submit" class="btn btn-primary">Anzeigen</button>
        <button type="button" class="btn btn-ghost" id="rp-month">Laufender Monat</button>
        <button type="button" class="btn btn-ghost" id="rp-prev-month">Vormonat</button>
      </div>
    </form>
    <div id="report-body" style="margin-top:var(--space-5);"></div>
  `;
  const form = document.getElementById("report-form");
  const setRange = (from, to) => { document.getElementById("rp-from").value = from; document.getElementById("rp-to").value = to; };
  document.getElementById("rp-month").addEventListener("click", () => { setRange(today.slice(0, 8) + "01", today); form.requestSubmit(); });
  document.getElementById("rp-prev-month").addEventListener("click", () => {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0");
    const last = new Date(y, d.getMonth() + 1, 0).getDate();
    setRange(`${y}-${m}-01`, `${y}-${m}-${String(last).padStart(2, "0")}`);
    form.requestSubmit();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    reportState = { customerId: document.getElementById("rp-customer").value, from: document.getElementById("rp-from").value, to: document.getElementById("rp-to").value };
    if (!reportState.customerId) { showFormError(form, "Bitte einen Kunden wählen."); return; }
    showFormError(form, "");
    await loadReport();
  });
  if (reportState.customerId) {
    await loadReport();
    return;
  }
  document.getElementById("report-body").innerHTML = customersCache.length === 0
    ? `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Ein Leistungsnachweis braucht einen Kunden mit erfassten Arbeitszeiten.</p><button type="button" class="btn btn-primary" id="rp-new-customer">Ersten Kunden anlegen</button></div>`
    : `<div class="empty-state"><h2>Kunde und Zeitraum wählen</h2><p>Dann erscheint hier die Aufstellung mit Summen, CSV-Export und Druckansicht.</p></div>`;
  document.getElementById("rp-new-customer")?.addEventListener("click", () => openCustomerDialog(null));
}

async function loadReport() {
  const body = document.getElementById("report-body");
  body.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt Leistungsnachweis …</span><div class="skeleton-block"></div><div class="skeleton-line"></div></div>`;
  const qs = new URLSearchParams({ customerId: reportState.customerId, from: reportState.from, to: reportState.to }).toString();
  let r;
  try {
    r = await api(`/api/reports/leistungsnachweis?${qs}`);
  } catch (err) {
    body.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    return;
  }
  const period = `${fmtDay(r.from)} – ${fmtDay(r.to)}`;
  body.innerHTML = `
    <div class="report-head">
      <h1>Leistungsnachweis ${escapeHtml(r.customer.name)}</h1>
      <p>Zeitraum ${period} · erstellt ${fmtDate(r.generatedAt)} · ${escapeHtml(me.brandName || "")}</p>
    </div>
    <div class="toolbar no-print" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">${escapeHtml(r.customer.name)} <span class="muted">${period}</span></h2>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="/api/reports/leistungsnachweis?${qs}&format=csv" download>${DOWNLOAD_ICON} CSV</a>
      <button type="button" class="btn btn-ghost btn-sm" id="rp-print">${PRINT_ICON} Drucken</button>
    </div>
    <ul class="kpi-grid" aria-label="Summen">
      <li><div class="kpi is-neutral"><span class="kpi-value">${fmtHours(r.totals.minutes)}</span><span class="kpi-label">Gesamt (${r.totals.entries} Einträge)</span></div></li>
      <li><div class="kpi is-ok"><span class="kpi-value">${fmtHours(r.totals.billableMinutes)}</span><span class="kpi-label">Abrechenbar</span></div></li>
      <li><div class="kpi is-neutral"><span class="kpi-value">${fmtHours(r.totals.nonBillableMinutes)}</span><span class="kpi-label">Nicht abrechenbar</span></div></li>
    </ul>
    ${r.contracts.length > 0 ? `<section class="card" style="margin-top:var(--space-4);"><h3>Verträge und Kontingent</h3><div class="table-wrap"><table class="data-table">
      <thead><tr><th>Vertrag</th><th>Art</th><th class="num">Abrechenbar im Zeitraum</th><th>Laufende Periode</th><th>Ablauf</th></tr></thead>
      <tbody>${r.contracts.map((c) => `<tr><td>${escapeHtml(c.name)}${c.active ? "" : ' <span class="badge">inaktiv</span>'}</td><td>${KIND_LABELS[c.kind]}</td><td class="num">${fmtHours(c.billableMinutesInRange)}${c.amountInRange != null ? `<br><span class="muted">${c.amountInRange.toLocaleString("de-DE", { style: "currency", currency: "EUR" })}</span>` : ""}</td><td>${quotaHtml(c.currentPeriod)}</td><td>${c.renewsAt ? `${fmtDay(c.renewsAt)} <span class="${RENEWAL_CLASS[c.renewalState] || ""}">${RENEWAL_LABELS[c.renewalState] || ""}</span>` : "—"}</td></tr>`).join("")}</tbody>
    </table></div></section>` : ""}
    <section class="card" style="margin-top:var(--space-4);">
      <h3>Leistungen je Ticket</h3>
      ${r.tickets.length === 0 ? `<p class="muted">Keine Zeiteinträge im Zeitraum.</p>` : `<div class="table-wrap"><table class="data-table">
        <thead><tr><th>Ticket</th><th>Datum</th><th>Mitarbeiter</th><th>Beschreibung</th><th class="num">Minuten</th><th>Abrechenbar</th></tr></thead>
        <tbody>${r.tickets.map((t) => `
          <tr><td colspan="4"><strong>T-${t.number}</strong> ${escapeHtml(t.title)} ${statusBadge(t.status)}</td><td class="num"><strong>${t.minutes}</strong></td><td>${fmtMinutes(t.billableMinutes)} abr.</td></tr>
          ${t.entries.map((e) => `<tr><td></td><td>${fmtDay(e.workedOn)}</td><td>${escapeHtml(e.authorName)}</td><td>${escapeHtml(e.description || "—")}</td><td class="num">${e.minutes}</td><td>${e.billable ? "✓ ja" : "– nein"}</td></tr>`).join("")}
        `).join("")}
        <tr><td colspan="4"><strong>Summe</strong></td><td class="num"><strong>${r.totals.minutes}</strong></td><td>${fmtMinutes(r.totals.billableMinutes)} abr.</td></tr>
        </tbody>
      </table></div>`}
    </section>
  `;
  document.getElementById("rp-print").addEventListener("click", () => window.print());
}

// --- Boot ---------------------------------------------------------------------------------------
(async function init() {
  wireTabs();
  window.addEventListener("hashchange", render);
  try {
    const [m, mt] = await Promise.all([api("/api/me"), api("/api/meta")]);
    me = m;
    meta = { ...meta, ...mt };
    if (me.isAdmin) document.getElementById("admin-link")?.classList.remove("hidden");
  } catch {}
  if (!location.hash) history.replaceState(null, "", "#/overview");
  render();
})();
