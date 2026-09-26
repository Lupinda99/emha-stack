const view = document.getElementById("view");
let me = { username: "", name: "", email: "", isAdmin: false, permissions: [], permsLocked: false };
// Rechte aus den Rollen (Einstellungen → Rollen). Der Server prüft selbst; hier nur ausblenden bzw.
// über data-perm deaktivieren (shared/perms-ui.js).
const can = (key) => !!window.stackPerms && window.stackPerms.can(key);
// Abgeschlossene Durchläufe ändert nur, wer den Nachweis zurücksetzen darf.
const mayWorkOn = (run) => can("runbooks.ausfuehren") && (run.status !== "erledigt" || can("runbooks.nachweis-zuruecksetzen"));
let customersCache = [];
let usersCache = [];
let templatesCache = [];

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Die Formularfelder setzen Fremddaten aber in `value="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDate(ts) {
  return ts ? new Date(ts).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" }) : "—";
}
function fmtDay(ts) {
  return ts ? new Date(ts).toLocaleDateString("de-DE", { dateStyle: "medium" }) : "—";
}
function fmtMinutes(min) {
  if (min == null || min === "") return "";
  const n = Number(min);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 60) return `${n} Min.`;
  const h = Math.floor(n / 60);
  const rest = n % 60;
  return rest ? `${h} Std. ${rest} Min.` : `${h} Std.`;
}
// <input type="date"> arbeitet mit dem Kalendertag; gespeichert wird das Ende dieses Tages (Ortszeit),
// damit „fällig am 30.09." nicht schon um Mitternacht als überfällig gilt.
function dayToDueAt(value) {
  if (!value) return null;
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 23, 59, 59, 0).getTime();
}
function dueAtToDay(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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

// --- Icons (24er viewBox, stroke currentColor) -------------------------------------------------
function icon(paths, size = 16) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
const ICON_UP = icon('<polyline points="18 15 12 9 6 15"></polyline>');
const ICON_DOWN = icon('<polyline points="6 9 12 15 18 9"></polyline>');
const ICON_TRASH = icon('<polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>');
const ICON_PLUS = icon('<line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>');
const ICON_PRINT = icon('<polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect>');
const ICON_CLIPBOARD = icon('<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect><path d="M9 14l2 2 4-4"></path>', 40);

// --- Zustand / Anzeige ------------------------------------------------------------------------
const STATUS_LABELS = { offen: "Offen", in_arbeit: "In Arbeit", erledigt: "Erledigt", abgebrochen: "Abgebrochen" };
const STATUS_MARK = { offen: "–", in_arbeit: "›", erledigt: "✓", abgebrochen: "✕" };
const STATUS_BADGE = { offen: "", in_arbeit: "badge-info", erledigt: "badge-ok", abgebrochen: "badge-danger" };
function statusBadge(run) {
  const s = run.status;
  // In eine `.badges`-Hülle statt lose Spans mit Leerzeichen dazwischen: eine <td> ist kein
  // Flex-Kontext, ohne Hülle überlappten sich Status- und Überfällig-Badge beim Zeilenumbruch
  // (Nutzer-Befund 2026-09-23, Übersicht „Überfällig" + Durchläufe-Liste).
  let html = `<span class="badge ${STATUS_BADGE[s] || ""}">${STATUS_MARK[s] || ""} ${STATUS_LABELS[s] || s}</span>`;
  if (run.overdue) html += `<span class="badge badge-warn">! Überfällig</span>`;
  return `<span class="badges">${html}</span>`;
}
function progressHtml(p, { large = false } = {}) {
  const done = p.total > 0 && p.finished === p.total;
  return `<span class="progress-cell"><span class="progress ${large ? "progress-lg" : ""} ${done ? "is-done" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.percent}" aria-label="Fortschritt ${p.percent} Prozent, ${escapeHtml(p.label)}"><span class="progress-fill" data-percent="${p.percent}"></span></span><span class="progress-text">${p.percent} % (${escapeHtml(p.label)})</span></span>`;
}
// Breite erst nach dem Einfügen setzen — kein Inline-Style im Markup.
function applyProgressWidths(scope) {
  scope.querySelectorAll(".progress-fill[data-percent]").forEach((el) => {
    el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.percent) || 0))}%`;
  });
}
function field(labelHtml, controlHtml) {
  return `<div class="field">${labelHtml}${controlHtml}</div>`;
}
function selectOptions(items, selected, { emptyLabel } = {}) {
  let html = emptyLabel != null ? `<option value="">${escapeHtml(emptyLabel)}</option>` : "";
  html += items.map((it) => `<option value="${escapeHtml(String(it.value))}" ${String(it.value) === String(selected ?? "") ? "selected" : ""}>${escapeHtml(it.label)}</option>`).join("");
  return html;
}
function assigneeOptions(selected, group = "") {
  const items = usersCache.map((u) => ({ value: u.username, label: u.name ? `${u.name} (${u.username})` : u.username }));
  if (selected && !usersCache.some((u) => u.username === selected)) items.unshift({ value: selected, label: selected });
  // Gruppen-Durchlauf (Zeitplan mit Gruppe): ohne Person liegt er bei der Gruppe.
  return selectOptions(items, selected, { emptyLabel: group ? `— Gruppe ${group} —` : "— nicht zugewiesen —" });
}

async function loadCustomers() {
  customersCache = (await api("/api/customers")).customers;
  return customersCache;
}
// Auswahlfelder (neuer Durchlauf, Filter) zeigen deaktivierte Kunden nicht an — an bestehenden
// Durchläufen bleibt der Name über customerName trotzdem sichtbar.
function activeCustomers() {
  return customersCache.filter((c) => c.active !== false);
}
async function loadUsers() {
  usersCache = (await api("/api/users")).users;
  return usersCache;
}
async function loadTemplates(includeArchived = false) {
  templatesCache = (await api(`/api/templates${includeArchived ? "" : "?archived=false"}`)).templates;
  return templatesCache;
}

// --- Dialoge -----------------------------------------------------------------------------------
// Offene Dialoge; ein Routenwechsel (Zurück-Taste, Tab) schließt sie, sonst läge die Overlay-Schicht
// über der neuen Ansicht und finge alle Klicks ab.
const openOverlays = new Set();
function closeAllDialogs() {
  for (const o of [...openOverlays]) o.close();
}
let dialogSeq = 0;
function openDialog(html, { wide = false } = {}) {
  const overlay = document.createElement("div");
  overlay.className = "overlay";
  overlay.innerHTML = `<div class="dialog-card ${wide ? "is-wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
  // Die Überschrift des Dialogs ist sein zugänglicher Name.
  const heading = overlay.querySelector("h2");
  if (heading) {
    heading.id = heading.id || `dialog-title-${++dialogSeq}`;
    overlay.firstElementChild.setAttribute("aria-labelledby", heading.id);
  }
  const opener = document.activeElement;
  const close = () => {
    openOverlays.delete(overlay);
    overlay.remove();
    document.removeEventListener("keydown", onKey);
    if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
  const first = overlay.querySelector("input, select, textarea, button");
  if (first) first.focus();
  overlay.close = close;
  openOverlays.add(overlay);
  return overlay;
}

// Never window.confirm()/alert() — those are native, block the whole tab and don't match the app.
function confirmDialog(message, { confirmLabel = "Löschen", danger = true } = {}) {
  return new Promise((resolve) => {
    const overlay = openDialog(`
      <h2>Bestätigen</h2>
      <p>${escapeHtml(message)}</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="confirm-no">Abbrechen</button>
        <button type="button" class="btn ${danger ? "btn-danger" : "btn-primary"}" id="confirm-yes">${escapeHtml(confirmLabel)}</button>
      </div>
    `);
    const finish = (result) => { overlay.close(); resolve(result); };
    overlay.querySelector("#confirm-no").addEventListener("click", () => finish(false));
    overlay.querySelector("#confirm-yes").addEventListener("click", () => finish(true));
    overlay.querySelector("#confirm-yes").focus();
  });
}

// --- Routing: #/overview | #/runs | #/runs/new | #/runs/:id | #/runs/:id/step/:n | #/templates |
// #/templates/new|:id | #/customers
// #/runs?customerId=<id>[&overdue=true] ist der ältere Deep-Link aus dem Kunden-Cockpit;
// #/runs?customer=<centralId> ist die verbindliche Console-Konvention (Z5) — beide werden geparst.
const TABS = ["overview", "runs", "templates", "customers", "automation"];
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = raw.split("?");
  const parts = pathPart.split("/");
  const tab = TABS.includes(parts[0]) ? parts[0] : "overview";
  // Vertrag 2.5: die Shell hängt ?customer= an die Wurzel-URL (vor dem #), nicht an den Hash — wenn
  // ein Modul-Link im Cockpit bereits einen eigenen Hash mitbringt (z. B. "#/runs"), würde die reine
  // Boot-Umleitung (init()) ihn nie sehen. location.search deshalb hier IMMER als Grundlage nehmen,
  // eine Query im Hash selbst (ältere Deep-Links) gewinnt bei Überschneidung (Review B3).
  const params = new URLSearchParams(location.search);
  for (const [key, value] of new URLSearchParams(queryPart || "")) params.set(key, value);
  return { tab, id: parts[1] || "", sub: parts[2] || "", subId: parts[3] || "", params };
}
// Nur positive ganze Zahlen sind IDs; alles andere ("abc", "0", "1.5") führt zum Leerzustand.
function parseId(raw) {
  return /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
}
// uuid v4-artig, wie sie der zentrale Kundenstamm als central_id vergibt.
function isUuid(raw) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(raw || ""));
}
// Löst eine central_id über den (bereits geladenen) Kunden-Cache in die lokale ID auf. Ohne Treffer
// (Kunde noch nicht synchronisiert) bleibt die uuid als Filterwert stehen — der Server liefert dann
// einfach keine Treffer, statt den Deep-Link stumm zu verwerfen.
function resolveCustomerId(raw) {
  if (!isUuid(raw)) return raw;
  const match = customersCache.find((c) => c.centralId === raw);
  return match ? String(match.id) : raw;
}
function notFoundHtml(what, backHash, backLabel) {
  return `<div class="empty-state"><h2>${escapeHtml(what)} nicht gefunden</h2><p>Der Eintrag existiert nicht oder wurde gelöscht.</p><a class="btn btn-primary" href="${backHash}">${escapeHtml(backLabel)}</a></div>`;
}
function isNotFound(err) {
  return err && (err.message === "Nicht gefunden" || err.message === "Kunde im Papierkorb");
}
function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function wireTabs() {
  const tablist = document.querySelector('[role="tablist"]');
  wireTablist(tablist, (tab) => {
    navigate(`#/${tab.dataset.tab}`);
    document.getElementById(tab.id)?.focus();
  });
}
function syncTabAttrs(activeTab) {
  document.querySelectorAll('[role="tablist"] [role="tab"]').forEach((btn) => {
    const selected = btn.dataset.tab === activeTab;
    btn.setAttribute("aria-selected", String(selected));
    btn.classList.toggle("active", selected);
    btn.tabIndex = selected ? 0 : -1;
  });
}

// Jeder Routenwechsel zählt hoch; eine Ansicht, deren Daten erst nach einem weiteren Wechsel
// eintreffen, schreibt nicht mehr (sonst gewänne bei schnellem Tab-Wechsel die langsamste Antwort).
let renderGen = 0;
function isStale(gen) {
  return gen !== renderGen;
}

async function render() {
  const gen = ++renderGen;
  closeAllDialogs();
  detachWorkModeKeys();
  const route = parseHash();
  syncTabAttrs(route.tab);
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt …</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  try {
    switch (route.tab) {
      case "runs": {
        if (route.id === "new") {
          await renderRuns();
          if (isStale(gen)) return;
          const templateId = parseId(route.params.get("template") || "");
          openNewRunDialog({ customerId: resolveCustomerId(route.params.get("customer") || ""), templateId: templateId || undefined });
          break;
        }
        if (route.id) {
          const id = parseId(route.id);
          if (!id) {
            view.innerHTML = notFoundHtml("Durchlauf", "#/runs", "Zu den Durchläufen");
            break;
          }
          if (route.sub === "step") {
            await renderRunWorkMode(id, parseId(route.subId) || 1);
            break;
          }
          // Mobil (< 640 px): ein laufender Durchlauf öffnet direkt im Arbeitsmodus beim ersten
          // offenen Schritt; "Alle Schritte" führt von dort in die Listenansicht (UX-Konzept 8).
          if (window.matchMedia("(max-width: 639px)").matches) {
            const r = await api(`/api/runs/${id}`).catch(() => null);
            if (isStale(gen)) return;
            if (r && (r.status === "offen" || r.status === "in_arbeit")) {
              const firstOpen = r.steps.findIndex((s) => !s.done && !s.skipped);
              navigate(`#/runs/${id}/step/${firstOpen >= 0 ? firstOpen + 1 : 1}`);
              return;
            }
          }
          await renderRunDetail(id);
          break;
        }
        // Deep-Link aus dem Kunden-Cockpit: ersetzt den Filter vollständig, wie der "Durchläufe"-Link
        // in der Kundenliste es auch tut. `customer` (uuid, Console-Konvention) hat Vorrang vor der
        // älteren lokalen `customerId`.
        const qCustomerUuid = route.params.get("customer");
        const qCustomerId = route.params.get("customerId");
        if (qCustomerUuid || qCustomerId) {
          if (qCustomerUuid) await loadCustomers();
          if (isStale(gen)) return;
          runsFilter = {
            ...emptyRunsFilter(),
            overdue: route.params.get("overdue") === "true",
            customerId: qCustomerUuid ? resolveCustomerId(qCustomerUuid) : qCustomerId,
          };
        }
        // Offboarding (doku, Paket rmm-p1-offboarding): #/runs?assignee=<Anmeldename>.
        const qAssignee = route.params.get("assignee");
        if (qAssignee) runsFilter = { ...emptyRunsFilter(), assignee: qAssignee.slice(0, 150) };
        await renderRuns();
        break;
      }
      case "templates": {
        if (route.id === "new") {
          await renderTemplateEditor(null);
          break;
        }
        if (route.id) {
          const id = parseId(route.id);
          if (id) await renderTemplateEditor(id);
          else view.innerHTML = notFoundHtml("Vorlage", "#/templates", "Zu den Vorlagen");
          break;
        }
        await renderTemplates();
        break;
      }
      case "customers":
        await renderCustomers();
        break;
      case "automation":
        await renderAutomation();
        break;
      case "overview":
      default:
        await renderOverview();
    }
  } catch (err) {
    if (isStale(gen)) return;
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
  applyProgressWidths(view);
}

// --- Gemeinsame Tabelle der Durchläufe ---------------------------------------------------------
function runsTableHtml(runs, { showAssignee = true } = {}) {
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Durchläufe</caption>
    <thead><tr><th scope="col">Titel</th><th scope="col">Vorlage</th><th scope="col">Kunde</th>${showAssignee ? '<th scope="col">Zuständig</th>' : ""}<th scope="col">Fällig</th><th scope="col">Fortschritt</th><th scope="col">Status</th></tr></thead>
    <tbody>${runs
      .map(
        (r) => `<tr data-id="${r.id}">
      <td><a class="row-link" href="#/runs/${r.id}">${escapeHtml(r.title)}</a>${r.subject ? `<span class="row-sub">${escapeHtml(r.subject)}</span>` : ""}</td>
      <td>${escapeHtml(r.templateName || "—")} <span class="muted">v${r.templateVersion}</span></td>
      <td>${escapeHtml(r.customerName || "—")}</td>
      ${showAssignee ? `<td>${escapeHtml(r.assigneeName || "—")}</td>` : ""}
      <td class="${r.overdue ? "status-warn" : ""}">${r.dueAt ? fmtDay(r.dueAt) : "—"}</td>
      <td>${progressHtml(r.progress)}</td>
      <td>${statusBadge(r)}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

// --- Übersicht ---------------------------------------------------------------------------------
async function renderOverview() {
  const gen = renderGen;
  const [dash, templates] = await Promise.all([api("/api/dashboard"), loadTemplates(true), loadUsers()]);
  if (isStale(gen)) return;
  const total = dash.counts.offen + dash.counts.inArbeit + dash.counts.erledigt + dash.counts.abgebrochen;

  if (total === 0 && templates.length === 0) {
    view.innerHTML = `<div class="empty-state">
      ${ICON_CLIPBOARD.replace('aria-hidden="true"', 'aria-hidden="true" class="icon"')}
      <h2>Noch keine Vorlagen und Durchläufe</h2>
      <p>runbooks führt wiederkehrende Abläufe — Mitarbeiter-Onboarding, Offboarding, Neukunden-Aufnahme, Wartungsroutinen — als Checkliste durch und hält fest, wer welchen Schritt wann erledigt hat. Zuerst eine Vorlage anlegen, dann daraus einen Durchlauf starten.</p>
      <button class="btn btn-primary" id="ov-first-template" data-perm="runbooks.vorlagen">Erste Vorlage anlegen</button>
    </div>`;
    document.getElementById("ov-first-template").addEventListener("click", () => navigate("#/templates/new"));
    return;
  }

  view.innerHTML = `
    <ul class="kpi-grid" aria-label="Kennzahlen">
      <li><a class="kpi is-neutral" href="#/runs" data-filter="offen"><span class="kpi-label">Offen</span><span class="kpi-value">${dash.counts.offen}</span></a></li>
      <li><a class="kpi" href="#/runs" data-filter="in_arbeit"><span class="kpi-label">In Arbeit</span><span class="kpi-value">${dash.counts.inArbeit}</span></a></li>
      <li><a class="kpi is-warn" href="#/runs" data-filter="overdue"><span class="kpi-label">Überfällig</span><span class="kpi-value">${dash.counts.ueberfaellig}</span></a></li>
      <li><a class="kpi is-ok" href="#/runs" data-filter="erledigt"><span class="kpi-label">Erledigt</span><span class="kpi-value">${dash.counts.erledigt}</span></a></li>
    </ul>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Überfällig</h2><span class="muted">${dash.overdue.length} ${dash.overdue.length === 1 ? "Durchlauf" : "Durchläufe"}</span></div>
      ${dash.overdue.length ? runsTableHtml(dash.overdue) : `<p class="muted">Kein Durchlauf ist überfällig.</p>`}
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Meine Durchläufe</h2><button class="btn btn-primary btn-sm" id="ov-new-run" data-perm="runbooks.ausfuehren">+ Durchlauf</button></div>
      ${dash.mine.length ? runsTableHtml(dash.mine, { showAssignee: false }) : `<p class="muted">Kein offener Durchlauf ist ${escapeHtml(me.name || "dir")} zugewiesen.</p>`}
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <h2>Offene Durchläufe je Zuständigem</h2>
      ${dash.byAssignee.length
        ? `<div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Offene Durchläufe je Zuständigem</caption>
        <thead><tr><th scope="col">Zuständig</th><th scope="col" class="num">Offen</th><th scope="col" class="num">In Arbeit</th><th scope="col" class="num">Überfällig</th></tr></thead>
        <tbody>${dash.byAssignee.map((a) => `<tr><td>${escapeHtml(a.assigneeName)}</td><td class="num">${a.offen}</td><td class="num">${a.inArbeit}</td><td class="num ${a.ueberfaellig ? "status-warn" : ""}">${a.ueberfaellig ? "! " : ""}${a.ueberfaellig}</td></tr>`).join("")}</tbody>
      </table></div>`
        : `<p class="muted">Keine offenen Durchläufe.</p>`}
    </section>
  `;
  view.querySelectorAll(".kpi[data-filter]").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      const f = a.dataset.filter;
      runsFilter = { ...emptyRunsFilter(), status: f === "overdue" ? "" : f, overdue: f === "overdue" };
      navigate("#/runs");
    })
  );
  document.getElementById("ov-new-run").addEventListener("click", () => openNewRunDialog());
}

// --- Durchläufe --------------------------------------------------------------------------------
function emptyRunsFilter() {
  return { status: "", overdue: false, customerId: "", assignee: "", templateId: "", q: "" };
}
let runsFilter = emptyRunsFilter();

async function renderRuns() {
  const gen = renderGen;
  await Promise.all([loadCustomers(), loadUsers(), loadTemplates(true)]);
  const params = new URLSearchParams();
  if (runsFilter.status) params.set("status", runsFilter.status);
  if (runsFilter.overdue) params.set("overdue", "true");
  if (runsFilter.customerId) params.set("customerId", runsFilter.customerId);
  if (runsFilter.assignee) params.set("assignee", runsFilter.assignee);
  if (runsFilter.templateId) params.set("templateId", runsFilter.templateId);
  if (runsFilter.q) params.set("q", runsFilter.q);
  const data = await api(`/api/runs${params.toString() ? "?" + params : ""}`);
  if (isStale(gen)) return;
  const anyFilter = Object.values(runsFilter).some((v) => v);

  view.innerHTML = `
    <div class="toolbar no-print" style="margin-bottom:var(--space-4);">
      <label class="sr-only" for="f-status">Status</label>
      <select id="f-status" style="max-width:160px;">${selectOptions(
        [{ value: "offen", label: "Offen" }, { value: "in_arbeit", label: "In Arbeit" }, { value: "erledigt", label: "Erledigt" }, { value: "abgebrochen", label: "Abgebrochen" }],
        runsFilter.status,
        { emptyLabel: "Alle Status" }
      )}</select>
      <label class="sr-only" for="f-customer">Kunde</label>
      <select id="f-customer" style="max-width:200px;">${selectOptions(activeCustomers().map((c) => ({ value: c.id, label: c.name })), runsFilter.customerId, { emptyLabel: "Alle Kunden" })}</select>
      <label class="sr-only" for="f-assignee">Zuständig</label>
      <select id="f-assignee" style="max-width:200px;">${selectOptions(usersCache.map((u) => ({ value: u.username, label: u.name || u.username })), runsFilter.assignee, { emptyLabel: "Alle Zuständigen" })}</select>
      <label class="sr-only" for="f-template">Vorlage</label>
      <select id="f-template" style="max-width:200px;">${selectOptions(templatesCache.map((t) => ({ value: t.id, label: t.name })), runsFilter.templateId, { emptyLabel: "Alle Vorlagen" })}</select>
      <label class="sr-only" for="f-q">Suche</label>
      <input id="f-q" type="search" placeholder="Suche …" value="${escapeHtml(runsFilter.q)}" style="max-width:200px;">
      <button type="button" class="chip" id="f-overdue" aria-pressed="${runsFilter.overdue}">! Überfällig</button>
      <span class="spacer"></span>
      ${anyFilter ? `<button class="btn btn-ghost btn-sm" id="f-reset">Filter zurücksetzen</button>` : ""}
      <button class="btn btn-primary" id="add-run-btn" data-perm="runbooks.ausfuehren">+ Durchlauf</button>
    </div>
    <div id="runs-body"></div>
  `;
  const onFilter = () => {
    runsFilter.status = document.getElementById("f-status").value;
    runsFilter.customerId = document.getElementById("f-customer").value;
    runsFilter.assignee = document.getElementById("f-assignee").value;
    runsFilter.templateId = document.getElementById("f-template").value;
    runsFilter.q = document.getElementById("f-q").value.trim();
    renderRuns();
  };
  ["f-status", "f-customer", "f-assignee", "f-template"].forEach((id) => document.getElementById(id).addEventListener("change", onFilter));
  let qTimer = null;
  document.getElementById("f-q").addEventListener("input", () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(onFilter, 300);
  });
  document.getElementById("f-overdue").addEventListener("click", () => {
    runsFilter.overdue = !runsFilter.overdue;
    renderRuns();
  });
  const resetFilter = () => {
    runsFilter = emptyRunsFilter();
    renderRuns();
  };
  document.getElementById("f-reset")?.addEventListener("click", resetFilter);
  document.getElementById("add-run-btn").addEventListener("click", () => openNewRunDialog());

  const body = document.getElementById("runs-body");
  if (data.runs.length === 0) {
    body.innerHTML = anyFilter
      ? `<div class="empty-state"><h2>Keine Treffer</h2><p>Kein Durchlauf passt zu den gewählten Filtern.</p><button class="btn btn-ghost" id="empty-reset">Filter zurücksetzen</button></div>`
      : `<div class="empty-state"><h2>Noch keine Durchläufe</h2><p>Ein Durchlauf ist eine Checkliste aus einer Vorlage für einen konkreten Fall — etwa das Onboarding einer bestimmten Person bei einem Kunden. Jeder erledigte Schritt wird mit Name und Zeitpunkt festgehalten.</p><button class="btn btn-primary" id="empty-new-run" data-perm="runbooks.ausfuehren">Ersten Durchlauf anlegen</button></div>`;
    document.getElementById("empty-reset")?.addEventListener("click", resetFilter);
    document.getElementById("empty-new-run")?.addEventListener("click", () => openNewRunDialog());
    return;
  }
  body.innerHTML = runsTableHtml(data.runs);
  applyProgressWidths(body);
}

async function openNewRunDialog(preset = {}) {
  await Promise.all([loadCustomers(), loadUsers(), loadTemplates(false)]);
  if (templatesCache.length === 0) {
    const go = await confirmDialog("Es gibt noch keine aktive Vorlage. Zuerst eine Vorlage anlegen?", { confirmLabel: "Vorlage anlegen", danger: false });
    if (go) navigate("#/templates/new");
    return;
  }
  const overlay = openDialog(`
    <h2>Durchlauf anlegen</h2>
    <form id="run-form" novalidate>
      ${field(`<label for="rf-template">Vorlage *</label>`, `<select id="rf-template" required>${selectOptions(templatesCache.map((t) => ({ value: t.id, label: `${t.name} (${t.stepCount} Schritte, v${t.version})` })), preset.templateId)}</select>`)}
      ${field(`<label for="rf-customer">Kunde</label>`, `<select id="rf-customer">${selectOptions(activeCustomers().map((c) => ({ value: c.id, label: c.name })), preset.customerId, { emptyLabel: "— kein Kunde —" })}</select>`)}
      ${field(`<label for="rf-device">Gerät (optional)</label>`, `<select id="rf-device" disabled><option value="">— kein Gerät —</option></select><span class="hint" id="rf-device-hint"></span>`)}
      ${field(`<label for="rf-subject">Betreff</label>`, `<input id="rf-subject" maxlength="200" placeholder="z. B. Name des Mitarbeiters, Monat der Wartung"><span class="hint">Wird an den Vorlagennamen angehängt und bildet den Titel.</span>`)}
      <div class="field-row">
        ${field(`<label for="rf-assignee">Zuständig</label>`, `<select id="rf-assignee">${assigneeOptions(preset.assignee ?? me.username)}</select>`)}
        ${field(`<label for="rf-due">Fällig am</label>`, `<input id="rf-due" type="date">`)}
      </div>
      <p id="rf-error" class="field-error" aria-live="polite"></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rf-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  overlay.querySelector("#rf-cancel").addEventListener("click", () => overlay.close());
  // Geräteauswahl (Ausbau-Runde 2026-09-24 "Rückverweise"): die Liste kommt live aus doku und
  // braucht die zentrale Kundenkennung des gewählten Kunden — ohne Kunde oder ohne zentrale
  // Kennung bleibt das Feld deaktiviert, statt eine leere Liste vorzugaukeln.
  const deviceSelect = overlay.querySelector("#rf-device");
  const deviceHint = overlay.querySelector("#rf-device-hint");
  async function loadDeviceOptions(customerId) {
    deviceSelect.innerHTML = `<option value="">— kein Gerät —</option>`;
    deviceSelect.disabled = true;
    deviceHint.textContent = "";
    if (!customerId) return;
    let data;
    try {
      data = await api(`/api/customers/${customerId}/devices`);
    } catch {
      deviceHint.textContent = "Geräteliste gerade nicht verfügbar.";
      return;
    }
    if (!data || data.available === false) {
      deviceHint.textContent = "Geräteliste gerade nicht verfügbar.";
      return;
    }
    const devices = data.devices || [];
    if (devices.length === 0) {
      deviceHint.textContent = "Keine Geräte in der Dokumentation hinterlegt.";
      return;
    }
    deviceSelect.innerHTML += devices.map((d) => `<option value="${escapeHtml(d.key)}" data-name="${escapeHtml(d.name)}">${escapeHtml(d.name)}${d.location ? ` (${escapeHtml(d.location)})` : ""}</option>`).join("");
    deviceSelect.disabled = false;
  }
  overlay.querySelector("#rf-customer").addEventListener("change", (ev) => loadDeviceOptions(ev.target.value || null));
  if (preset.customerId) loadDeviceOptions(preset.customerId);
  overlay.querySelector("#run-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const errEl = overlay.querySelector("#rf-error");
    errEl.textContent = "";
    const deviceOpt = deviceSelect.selectedOptions[0];
    try {
      const run = await api("/api/runs", {
        method: "POST",
        body: {
          templateId: Number(overlay.querySelector("#rf-template").value),
          customerId: overlay.querySelector("#rf-customer").value || null,
          subject: overlay.querySelector("#rf-subject").value,
          assignee: overlay.querySelector("#rf-assignee").value,
          dueAt: dayToDueAt(overlay.querySelector("#rf-due").value),
          deviceKey: deviceSelect.value || null,
          deviceName: deviceSelect.value ? deviceOpt?.dataset.name || deviceOpt?.textContent || "" : "",
        },
      });
      overlay.close();
      navigate(`#/runs/${run.id}`);
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
}

// --- Arbeitsmodus: ein Schritt pro Bildschirm, für Mobil und "eine Aufgabe jetzt" -------------
// Eigener Tastatur-Handler wird bei jedem Routenwechsel entfernt (render() ruft detachWorkModeKeys()
// vor dem Rendern der neuen Ansicht auf), sonst blieben nach dem Verlassen des Arbeitsmodus globale
// Enter/Pfeil-Handler aktiv.
let wmKeydownHandler = null;
function detachWorkModeKeys() {
  if (wmKeydownHandler) {
    document.removeEventListener("keydown", wmKeydownHandler);
    wmKeydownHandler = null;
  }
}

async function renderRunWorkMode(id, stepNumber) {
  const gen = renderGen;
  let report = null;
  let notFoundReason = "";
  try {
    [report] = await Promise.all([api(`/api/runs/${id}/report`), loadUsers()]);
  } catch (err) {
    if (!isNotFound(err)) throw err;
    notFoundReason = err.message;
  }
  if (isStale(gen)) return;
  if (!report) {
    view.innerHTML = notFoundReason === "Kunde im Papierkorb"
      ? `<div class="empty-state"><h2>Kunde im Papierkorb</h2><p>Der Kunde dieses Durchlaufs wurde gelöscht und liegt im Papierkorb des Kundenstamms.</p><a class="btn btn-primary" href="#/runs">Zu den Durchläufen</a></div>`
      : notFoundHtml("Durchlauf", "#/runs", "Zu den Durchläufen");
    return;
  }
  const run = report.run;
  const steps = run.steps;
  const total = steps.length;
  if (total === 0) {
    await renderRunDetail(id);
    return;
  }
  const idx = Math.max(0, Math.min((stepNumber || 1) - 1, total - 1));
  const step = steps[idx];
  const locked = run.status === "abgebrochen" || !mayWorkOn(run);

  view.innerHTML = `
    <div class="no-print work-mode">
      <p><a href="#/runs/${id}">← Alle Schritte</a></p>
      <div class="work-head">
        <div class="work-customer">${escapeHtml(run.customerName || "Ohne Kunde")}${run.subject ? " · " + escapeHtml(run.subject) : ""}</div>
        <h2>${escapeHtml(run.title)}</h2>
        <div class="run-progress">${progressHtml(run.progress, { large: true })}</div>
        <div class="work-step-count">Schritt ${idx + 1} von ${total}</div>
      </div>
      <section class="card work-step-card">
        <div class="step-title-row">
          <span class="step-num">${step.position}.</span>
          <h3 class="step-title">${escapeHtml(step.title)}</h3>
          ${step.required ? `<span class="badge badge-info">Pflicht</span>` : `<span class="badge">optional</span>`}
          ${step.skipped ? `<span class="badge badge-warn">→ übersprungen</span>` : ""}
          ${step.done ? `<span class="badge badge-ok">✓ erledigt</span>` : ""}
        </div>
        <div class="step-meta">
          ${step.role ? `<span>Rolle: ${escapeHtml(step.role)}</span>` : ""}
          ${step.estimateMinutes ? `<span>ca. ${fmtMinutes(step.estimateMinutes)}</span>` : ""}
        </div>
        ${step.description ? `<p class="step-desc-full">${escapeHtml(step.description)}</p>` : ""}
        ${stepProofHtml(step)}
        <div class="field" style="margin-top:var(--space-3);">
          <label for="wm-note">Notiz / Nachweis</label>
          <textarea id="wm-note" rows="3" maxlength="2000" ${locked ? "disabled" : ""}>${escapeHtml(step.note || "")}</textarea>
          <span class="hint step-note-status" id="wm-note-status">Wird beim Verlassen des Feldes gespeichert.</span>
        </div>
        <div class="field">
          <label for="wm-proof-url">Link zum Nachweis (optional)</label>
          <input id="wm-proof-url" type="url" maxlength="500" value="${escapeHtml(step.proofUrl || "")}" placeholder="https://…" ${locked ? "disabled" : ""}>
        </div>
        <p id="wm-error" class="field-error" aria-live="polite"></p>
        <div class="actions work-actions">
          <button type="button" class="btn btn-ghost" id="wm-prev" ${idx === 0 ? "disabled" : ""}>← Zurück</button>
          ${locked ? "" : `<button type="button" class="btn btn-primary" id="wm-done">${step.done ? "Wieder öffnen" : "✓ Erledigt"}</button>`}
          ${!locked && !step.done && !step.skipped ? `<button type="button" class="btn btn-ghost" id="wm-skip">Überspringen …</button>` : ""}
          <button type="button" class="btn btn-ghost" id="wm-next" ${idx === total - 1 ? "disabled" : ""}>Weiter →</button>
        </div>
      </section>
      <section class="card work-extra" style="margin-top:var(--space-4);">
        <dl class="facts">
          <div class="fact"><dt>Zugangsdaten/Dokumente</dt><dd>${run.customerCentralId ? `<a href="${escapeHtml(window.stack.url("doku"))}/?customer=${escapeHtml(run.customerCentralId)}" target="_blank" rel="noopener">Kundenakte in doku öffnen</a>` : "—"}</dd></div>
          <div class="fact"><dt>Verknüpftes Ticket</dt><dd><input id="wm-ticket" aria-label="Verknüpftes Ticket" maxlength="120" placeholder="z. B. T-1234 oder Link" value="${escapeHtml(run.ticketRef || "")}" ${locked ? "disabled" : ""}>${/^https?:\/\//.test(run.ticketRef || "") ? ` <a href="${escapeHtml(run.ticketRef)}" target="_blank" rel="noopener">öffnen</a>` : ""}</dd></div>
        </dl>
      </section>
      <p class="work-link"><a href="#/runs/${id}">Alle Schritte (Listenansicht)</a></p>
    </div>
  `;
  applyProgressWidths(view);
  wireWorkMode(run, step, idx, total, locked);
}

function wireWorkMode(run, step, idx, total, locked) {
  const errEl = document.getElementById("wm-error");
  const showErr = (msg) => { errEl.textContent = msg; };
  const goto = (n) => navigate(`#/runs/${run.id}/step/${n}`);

  document.getElementById("wm-prev")?.addEventListener("click", () => goto(idx));
  document.getElementById("wm-next")?.addEventListener("click", () => goto(idx + 2));

  const patchThisStep = async (body) => {
    showErr("");
    try {
      await api(`/api/runs/${run.id}/steps/${step.id}`, { method: "PATCH", body });
      return true;
    } catch (err) {
      showErr(err.message);
      return false;
    }
  };

  document.getElementById("wm-done")?.addEventListener("click", async () => {
    const wasDone = step.done;
    const body = { done: !wasDone };
    if (wasDone) {
      const reason = await askReopenReason(step);
      if (reason == null) return;
      body.reason = reason;
    }
    if (!(await patchThisStep(body))) return;
    // Erledigt → weiter zum nächsten offenen Schritt (letzter Schritt bleibt hier stehen und zeigt
    // den neuen Zustand); Wieder-öffnen bleibt auf demselben Schritt.
    if (!wasDone && idx < total - 1) navigate(`#/runs/${run.id}/step/${idx + 2}`);
    else await renderRunWorkMode(run.id, idx + 1);
  });
  document.getElementById("wm-skip")?.addEventListener("click", () => {
    openSkipDialog(run, step.id, step.required, async () => {
      if (idx < total - 1) navigate(`#/runs/${run.id}/step/${idx + 2}`);
      else await renderRunWorkMode(run.id, idx + 1);
    });
  });

  const noteEl = document.getElementById("wm-note");
  const noteStatus = document.getElementById("wm-note-status");
  const noteOriginal = noteEl.value;
  noteEl.addEventListener("blur", async () => {
    if (noteEl.value.trim() === noteOriginal.trim()) return;
    if (await patchThisStep({ note: noteEl.value })) {
      noteStatus.textContent = `Auto-gespeichert ${new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
      setTimeout(() => (noteStatus.textContent = "Wird beim Verlassen des Feldes gespeichert."), 3000);
    }
  });
  const proofEl = document.getElementById("wm-proof-url");
  const proofOriginal = proofEl.value;
  proofEl.addEventListener("blur", async () => {
    if (proofEl.value.trim() === proofOriginal.trim()) return;
    await patchThisStep({ proofUrl: proofEl.value.trim() });
  });

  const ticketEl = document.getElementById("wm-ticket");
  const ticketOriginal = ticketEl.value;
  ticketEl.addEventListener("blur", async () => {
    if (ticketEl.value.trim() === ticketOriginal.trim()) return;
    showErr("");
    try {
      await api(`/api/runs/${run.id}`, { method: "PATCH", body: { ticketRef: ticketEl.value } });
    } catch (err) {
      showErr(err.message);
    }
  });

  // Enter = Erledigt, Pfeile vor/zurück — nur wenn kein Formularfeld fokussiert ist (UX-Konzept 8).
  detachWorkModeKeys();
  wmKeydownHandler = (e) => {
    const tag = document.activeElement?.tagName || "";
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
    if (e.key === "Enter" && !locked) {
      e.preventDefault();
      document.getElementById("wm-done")?.click();
    } else if (e.key === "ArrowLeft" && idx > 0) {
      e.preventDefault();
      goto(idx);
    } else if (e.key === "ArrowRight" && idx < total - 1) {
      e.preventDefault();
      goto(idx + 2);
    }
  };
  document.addEventListener("keydown", wmKeydownHandler);
}

// --- Durchlauf-Detail --------------------------------------------------------------------------
// Der Report enthält den Durchlauf samt Schritten bereits — ein Aufruf reicht für Ansicht und Druck.
async function renderRunDetail(id, { focusId } = {}) {
  const gen = renderGen;
  let report = null;
  let notFoundReason = "";
  try {
    [report] = await Promise.all([api(`/api/runs/${id}/report`), loadUsers()]);
  } catch (err) {
    if (!isNotFound(err)) throw err;
    notFoundReason = err.message;
  }
  if (isStale(gen)) return;
  if (!report) {
    // Kunde im Papierkorb: eigener Hinweis statt "nicht gefunden" — mit Link zum Kundenstamm, wo
    // das Wiederherstellen passiert (wie im Kunden-Reiter).
    view.innerHTML = notFoundReason === "Kunde im Papierkorb"
      ? `<div class="empty-state"><h2>Kunde im Papierkorb</h2><p>Der Kunde dieses Durchlaufs wurde gelöscht und liegt im Papierkorb des Kundenstamms. Wiederherstellen geschieht dort — danach ist der Durchlauf wieder sichtbar.</p><a class="btn btn-primary" href="#/runs">Zu den Durchläufen</a> <a class="btn btn-ghost" href="${escapeHtml(window.stack.url("customers"))}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a></div>`
      : notFoundHtml("Durchlauf", "#/runs", "Zu den Durchläufen");
    return;
  }
  const run = report.run;
  const locked = run.status === "abgebrochen" || !mayWorkOn(run);
  const totalMinutes = run.steps.reduce((s, x) => s + (Number(x.estimateMinutes) || 0), 0);

  view.innerHTML = `
    <div class="no-print">
      <p><a href="#/runs">← Alle Durchläufe</a></p>
      <section class="card">
        <div class="run-head">
          <div>
            <h2>${escapeHtml(run.title)}</h2>
            <div class="badges" style="margin-top:var(--space-2);">${statusBadge(run)} ${report.changesAfterCompletion ? `<span class="badge badge-warn">! nach Abschluss geändert (${report.changesAfterCompletion})</span>` : ""} <span class="muted">Vorlage „${escapeHtml(run.templateName || "gelöscht")}“ v${run.templateVersion}</span></div>
          </div>
          <div class="actions-right">
            <button class="btn btn-ghost" id="rd-print" title="Nachweis drucken">${ICON_PRINT} Drucken</button>
            ${runStatusButtonHtml(run.status)}
            ${me.isAdmin ? `<button class="btn btn-ghost" id="rd-delete" title="Durchlauf löschen">${ICON_TRASH} Löschen</button>` : ""}
          </div>
        </div>
        <div class="run-progress">${progressHtml(run.progress, { large: true })}</div>
        <dl class="facts" style="margin-top:var(--space-4);">
          <div class="fact"><dt>Kunde</dt><dd>${escapeHtml(run.customerName || "—")}</dd></div>
          <div class="fact"><dt>Betreff</dt><dd>${escapeHtml(run.subject || "—")}</dd></div>
          <div class="fact"><dt>Zuständig</dt><dd><select id="rd-assignee" aria-label="Zuständig" ${locked ? "disabled" : ""} style="max-width:260px;">${assigneeOptions(run.assignee, run.assigneeGroup)}</select>${run.assigneeGroup ? `<span class="hint">Gruppe ${escapeHtml(run.assigneeGroup)}${run.assignee ? " — von einer Person übernommen" : " — jede Person der Gruppe kann übernehmen"}</span>` : ""}</dd></div>
          <div class="fact"><dt>Fällig am</dt><dd><input id="rd-due" type="date" aria-label="Fällig am" value="${dueAtToDay(run.dueAt)}" ${locked ? "disabled" : ""} style="max-width:200px;"> ${run.overdue ? `<span class="status-warn">! überfällig</span>` : ""}</dd></div>
          <div class="fact"><dt>Ticket</dt><dd><input id="rd-ticket" aria-label="Verknüpftes Ticket" maxlength="120" placeholder="z. B. T-1234 oder Link" value="${escapeHtml(run.ticketRef || "")}" ${locked ? "disabled" : ""} style="max-width:260px;">${/^https?:\/\//.test(run.ticketRef || "") ? ` <a href="${escapeHtml(run.ticketRef)}" target="_blank" rel="noopener">öffnen</a>` : ""}</dd></div>
          ${run.deviceKey ? `<div class="fact"><dt>Gerät</dt><dd><a href="${escapeHtml(window.stack.url("doku"))}/?customer=${escapeHtml(run.customerCentralId || "")}&device=${escapeHtml(run.deviceKey)}#/geraet" target="_blank" rel="noopener">${escapeHtml(run.deviceName || run.deviceKey)}</a></dd></div>` : ""}
          <div class="fact"><dt>Zugangsdaten/Dokumente</dt><dd>${run.customerCentralId ? `<a href="${escapeHtml(window.stack.url("doku"))}/?customer=${escapeHtml(run.customerCentralId)}" target="_blank" rel="noopener">Kundenakte in doku öffnen</a>` : "—"}</dd></div>
          <div class="fact"><dt>Angelegt</dt><dd>${fmtDate(run.createdAt)} von ${escapeHtml(run.createdBy || "—")}</dd></div>
          ${run.startedAt ? `<div class="fact"><dt>Begonnen</dt><dd>${fmtDate(run.startedAt)}</dd></div>` : ""}
          ${run.completedAt ? `<div class="fact"><dt>Abgeschlossen</dt><dd>${fmtDate(run.completedAt)}</dd></div>` : ""}
          ${totalMinutes ? `<div class="fact"><dt>Geschätzt</dt><dd>${fmtMinutes(totalMinutes)}</dd></div>` : ""}
        </dl>
        ${run.status === "erledigt" && run.customerId != null ? `<div class="portal-toggle" style="margin-top:var(--space-4);">
          <label class="switch-line"><input type="checkbox" role="switch" id="rd-portal"${run.portalVisible ? " checked" : ""}${can("runbooks.portal") ? "" : " disabled"}> Wartungsnachweis im Kundenportal zeigen</label>
          <span class="hint">Kontakte des Kunden mit Zugang „alle Tickets“ sehen den festgeschriebenen Abschlussstand: Titel, Gerät, Datum und je Schritt Titel/Status/Datum — nie Notizen, Nachweis-Links oder Namen. Wird der Durchlauf wieder geöffnet, verschwindet er aus dem Portal, bis er neu freigegeben wird.</span>
          ${run.portalVisible && run.portalReleasedAt ? `<span class="hint">Freigegeben am ${fmtDate(run.portalReleasedAt)}${run.portalReleasedBy ? ` von ${escapeHtml(run.portalReleasedBy === "übernommen" ? "Übernahme (vor Einführung der Freigabe)" : run.portalReleasedBy)}` : ""}${run.portalSha256 ? ` · Prüfsumme ${escapeHtml(run.portalSha256.slice(0, 12))}…` : ""}</span>` : ""}
        </div>` : ""}
        <div class="field" style="margin-top:var(--space-4);">
          <label for="rd-notes">Notizen zum Durchlauf</label>
          <textarea id="rd-notes" rows="2" maxlength="4000" ${locked ? "disabled" : ""}>${escapeHtml(run.notes)}</textarea>
          <span class="hint" id="rd-notes-status">${locked ? "Abgebrochener Durchlauf — zum Bearbeiten wieder aufnehmen." : "Wird beim Verlassen des Feldes gespeichert."}</span>
        </div>
        <p id="rd-error" class="field-error" aria-live="polite"></p>
      </section>

      <section class="card" style="margin-top:var(--space-5);">
        <div class="card-head"><h2>Schritte</h2><span class="muted">${escapeHtml(run.progress.label)} abgeschlossen</span></div>
        <ol class="step-list" id="step-list">
          ${run.steps.map((s) => stepItemHtml(s, locked)).join("")}
        </ol>
      </section>

      <section class="card" style="margin-top:var(--space-5);">
        <details class="run-history">
          <summary><h2 style="display:inline;">Verlauf</h2> <span class="muted">${report.events.length} ${report.events.length === 1 ? "Eintrag" : "Einträge"}</span></summary>
          ${runHistoryHtml(report)}
        </details>
      </section>
    </div>
    ${reportHtml(report)}
  `;
  applyProgressWidths(view);
  wireRunDetail(run);
  wireRunPortal(run);
  if (focusId) document.getElementById(focusId)?.focus();
}

// Wartungsnachweis im Kundenportal (Tiefe-Runde portal-inhalte): Schalter je Durchlauf, Vorgabe aus.
function wireRunPortal(run) {
  const box = document.getElementById("rd-portal");
  if (!box) return;
  box.addEventListener("change", async () => {
    const want = box.checked;
    box.checked = !want;
    if (want) {
      const ok = await stackDialog.confirm("Den Wartungsnachweis dieses Durchlaufs im Kundenportal zeigen? Sichtbar ist der festgeschriebene Abschlussstand für Kontakte des Kunden mit Zugang „alle Tickets“ — ohne Notizen, Nachweis-Links und Namen.", { title: "Im Kundenportal freigeben", confirmLabel: "Freigeben" });
      if (!ok) return;
    }
    box.disabled = true;
    try {
      const r = await api(`/api/runs/${run.id}/portal`, { method: "PATCH", body: { visible: want } });
      box.checked = r.portalVisible;
      stackDialog.notice(r.portalVisible ? "Im Kundenportal sichtbar." : "Im Kundenportal ausgeblendet.");
    } catch (err) {
      stackDialog.error(err.message);
    } finally {
      box.disabled = false;
    }
  });
}

// Verlauf (R2): unveränderliches Ereignisprotokoll des Durchlaufs, älteste zuerst.
function runHistoryHtml(report) {
  if (!report.events.length) return `<p class="muted">Noch keine Einträge.</p>`;
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Verlauf des Durchlaufs</caption>
    <thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Wer</th><th scope="col">Was</th><th scope="col">Begründung</th></tr></thead>
    <tbody>${report.events
      .map(
        (e) => `<tr${report.run.firstCompletedAt && e.at > report.run.firstCompletedAt ? ' class="after-completion"' : ""}>
      <td>${fmtDate(e.at)}</td>
      <td>${escapeHtml(e.actor || "—")}</td>
      <td>${escapeHtml(e.label)}${e.stepTitle ? ` — ${escapeHtml(e.stepTitle)}` : ""}${e.action === "run_completed" && e.after && e.after.sha256 ? `<span class="row-sub">Prüfsumme ${escapeHtml(e.after.sha256.slice(0, 16))}…</span>` : ""}${auditDiffHtml(e)}</td>
      <td>${escapeHtml(e.reason || "")}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

// Zurücksetzen eines abgehakten/übersprungenen Schritts nur mit Begründung (R2).
async function askReopenReason(step) {
  const reason = await stackDialog.prompt(
    `Schritt „${step ? step.title : ""}“ zurücksetzen? Der bisherige Nachweis (wer, wann) bleibt im Verlauf erhalten. Bitte kurz begründen (mindestens 5 Zeichen).`,
    { title: "Schritt zurücksetzen", confirmLabel: "Zurücksetzen", value: "" }
  );
  if (reason == null) return null;
  const trimmed = String(reason).trim();
  if (trimmed.length < 5) {
    await stackDialog.warn("Die Begründung braucht mindestens 5 Zeichen — der Schritt bleibt abgehakt.");
    return null;
  }
  return trimmed;
}

// Abgebrochen lässt sich wieder aufnehmen, Erledigtes weder abbrechen noch wieder aufnehmen.
function runStatusButtonHtml(status) {
  if (status === "abgebrochen") return `<button class="btn btn-primary" id="rd-resume">Wieder aufnehmen</button>`;
  if (status === "erledigt") return "";
  return `<button class="btn btn-danger" id="rd-cancel">Abbrechen</button>`;
}

function stepStateClass(s) {
  if (s.done) return "is-done";
  if (s.skipped) return "is-skipped";
  return "";
}

function proofLinkHtml(s) {
  if (!s.proofUrl) return "";
  // Nur echte Web-Links werden klickbar; alles andere (Ablagepfad, Ticketnummer) bleibt Text.
  return /^https?:\/\//i.test(s.proofUrl)
    ? ` — Nachweis: <a href="${escapeHtml(s.proofUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.proofUrl)}</a>`
    : ` — Nachweis: ${escapeHtml(s.proofUrl)}`;
}

function stepProofHtml(s) {
  if (s.done) return `<div class="step-proof">✓ Erledigt von <strong>${escapeHtml(s.doneBy || "—")}</strong> am ${fmtDate(s.doneAt)}${proofLinkHtml(s)}</div>`;
  if (s.skipped) return `<div class="step-proof">→ Übersprungen von <strong>${escapeHtml(s.doneBy || "—")}</strong> am ${fmtDate(s.doneAt)}${s.skipReason ? ` — Grund: ${escapeHtml(s.skipReason)}` : ""}</div>`;
  return "";
}

function stepToolButtonHtml(s, locked) {
  if (locked) return "";
  if (s.done || s.skipped) return `<button type="button" class="btn btn-ghost btn-sm step-reopen" data-step="${s.id}">Wieder öffnen</button>`;
  return `<button type="button" class="btn btn-ghost btn-sm step-skip" data-step="${s.id}" data-required="${s.required ? 1 : 0}">Überspringen …</button>`;
}

function stepItemHtml(s, locked) {
  return `<li class="step-item ${stepStateClass(s)}" data-step="${s.id}">
    <div class="step-check-wrap">
      <input type="checkbox" class="step-check" id="step-${s.id}" data-step="${s.id}" ${s.done ? "checked" : ""} ${locked ? "disabled" : ""} aria-label="Schritt ${s.position} erledigt: ${escapeHtml(s.title)}">
    </div>
    <div class="step-body">
      <div class="step-title-row">
        <span class="step-num">${s.position}.</span>
        <label class="step-title" for="step-${s.id}">${escapeHtml(s.title)}</label>
        ${s.required ? `<span class="badge badge-info">Pflicht</span>` : `<span class="badge">optional</span>`}
        ${s.skipped ? `<span class="badge badge-warn">→ übersprungen</span>` : ""}
      </div>
      <div class="step-meta">
        ${s.role ? `<span>Rolle: ${escapeHtml(s.role)}</span>` : ""}
        ${s.estimateMinutes ? `<span>ca. ${fmtMinutes(s.estimateMinutes)}</span>` : ""}
      </div>
      ${s.description ? `<details class="step-desc"><summary>Beschreibung</summary><p>${escapeHtml(s.description)}</p></details>` : ""}
      ${stepProofHtml(s)}
      <div class="step-tools">
        <div class="step-note field">
          <label class="sr-only" for="note-${s.id}">Notiz zu Schritt ${s.position}</label>
          <textarea id="note-${s.id}" class="step-note-input" data-step="${s.id}" rows="1" maxlength="2000" placeholder="Notiz (z. B. Ticketnummer, Seriennummer)" ${locked ? "disabled" : ""}>${escapeHtml(s.note || "")}</textarea>
          <span class="step-note-status" id="note-status-${s.id}"></span>
        </div>
        ${stepToolButtonHtml(s, locked)}
      </div>
    </div>
  </li>`;
}

// Schrittstatus im Nachweis (server: /api/runs/:id/report liefert erledigt|übersprungen|offen).
const PRINT_STEP_STATUS = { erledigt: "✓ erledigt", übersprungen: "→ übersprungen", offen: "– offen" };

const SOURCE_LABELS = { manual: "von Hand angelegt", schedule: "Zeitplan", ticket: "aus Ticket", emergency: "Notfallübung (Notfallhandbuch)" };
function reportHtml(report) {
  const r = report.run;
  const afterCompletion = report.events.filter((e) => r.firstCompletedAt && e.at > r.firstCompletedAt && e.action !== "run_status" && e.action !== "run_completed");
  return `<section class="print-only print-report" aria-hidden="true">
    <h1>Nachweis: ${escapeHtml(r.title)}</h1>
    <dl class="print-head">
      <dt>Kunde</dt><dd>${escapeHtml(r.customerName || "—")}</dd>
      <dt>Betreff</dt><dd>${escapeHtml(r.subject || "—")}</dd>
      <dt>Vorlage</dt><dd>${escapeHtml(r.templateName || "—")} (Version ${r.templateVersion})</dd>
      <dt>Zuständig</dt><dd>${escapeHtml(r.assigneeName || "—")}</dd>
      <dt>Quelle</dt><dd>${escapeHtml(SOURCE_LABELS[report.source] || report.source || "—")}</dd>
      ${report.ticketRef ? `<dt>Ticket</dt><dd>${escapeHtml(report.ticketRef)}</dd>` : ""}
      ${report.deviceName ? `<dt>Gerät</dt><dd>${escapeHtml(report.deviceName)}</dd>` : ""}
      <dt>Status</dt><dd>${escapeHtml(STATUS_LABELS[r.status] || r.status)} — ${escapeHtml(r.progress.label)} Schritte abgeschlossen (${r.progress.percent} %)</dd>
      <dt>Fällig am</dt><dd>${fmtDay(r.dueAt)}</dd>
      <dt>Angelegt</dt><dd>${fmtDate(r.createdAt)} von ${escapeHtml(r.createdBy || "—")}</dd>
      <dt>Abgeschlossen</dt><dd>${r.completedAt ? fmtDate(r.completedAt) : "—"}</dd>
      ${report.completionHash ? `<dt>Prüfsumme</dt><dd>SHA-256 ${escapeHtml(report.completionHash)}</dd>` : ""}
      ${report.changesAfterCompletion ? `<dt>Hinweis</dt><dd>! Nach dem ersten Abschluss ${report.changesAfterCompletion} ${report.changesAfterCompletion === 1 ? "Änderung" : "Änderungen"} — siehe Protokoll unten</dd>` : ""}
      ${r.notes ? `<dt>Notizen</dt><dd>${escapeHtml(r.notes)}</dd>` : ""}
    </dl>
    <table>
      <caption class="sr-only">Schritte-Nachweis</caption>
      <thead><tr><th scope="col">Nr.</th><th scope="col">Schritt</th><th scope="col">Status</th><th scope="col">Wer</th><th scope="col">Wann</th><th scope="col">Notiz</th><th scope="col">Nachweis</th></tr></thead>
      <tbody>${report.steps
        .map(
          (s) => `<tr><td>${s.position}</td><td>${escapeHtml(s.title)}${s.required ? " *" : ""}</td><td>${PRINT_STEP_STATUS[s.status] || PRINT_STEP_STATUS.offen}</td><td>${escapeHtml(s.by || "")}</td><td>${s.at ? fmtDate(s.at) : ""}</td><td>${escapeHtml(s.note || "")}</td><td class="print-proof">${escapeHtml(s.proofUrl || "")}</td></tr>`
        )
        .join("")}</tbody>
    </table>
    ${afterCompletion.length
      ? `<h2>Änderungen nach Abschluss</h2>
    <table>
      <caption class="sr-only">Änderungen nach Abschluss</caption>
      <thead><tr><th scope="col">Wann</th><th scope="col">Wer</th><th scope="col">Was</th><th scope="col">Begründung</th></tr></thead>
      <tbody>${afterCompletion.map((e) => `<tr><td>${fmtDate(e.at)}</td><td>${escapeHtml(e.actor || "")}</td><td>${escapeHtml(e.label)}${e.stepTitle ? ` — ${escapeHtml(e.stepTitle)}` : ""}</td><td>${escapeHtml(e.reason || "")}</td></tr>`).join("")}</tbody>
    </table>`
      : ""}
    <p class="print-footer">* Pflichtschritt. Gedruckt am ${fmtDate(report.generatedAt)} von ${escapeHtml(report.generatedBy)} — ${escapeHtml(report.brandName)}</p>
    <div class="signature-row">
      <div>Datum, Unterschrift Bearbeiter</div>
      <div>Datum, Unterschrift Kunde</div>
    </div>
  </section>`;
}

function wireRunDetail(run) {
  const errEl = document.getElementById("rd-error");
  const showErr = (msg) => { errEl.textContent = msg; };
  const patchRun = async (body) => {
    showErr("");
    try {
      await api(`/api/runs/${run.id}`, { method: "PATCH", body });
      return true;
    } catch (err) {
      showErr(err.message);
      return false;
    }
  };
  // Notizen speichern beim Verlassen des Feldes — meist genau dann, wenn daneben ein Ankreuzfeld
  // geklickt wird. Vor dem Neuzeichnen warten wir auf diese Speicherungen, sonst zeigt die neue
  // Ansicht kurz den alten Notiztext.
  const pendingNoteSaves = new Set();
  const patchStep = async (stepId, body) => {
    showErr("");
    try {
      await api(`/api/runs/${run.id}/steps/${stepId}`, { method: "PATCH", body });
      await Promise.allSettled([...pendingNoteSaves]);
      await renderRunDetail(run.id, { focusId: `step-${stepId}` });
      return true;
    } catch (err) {
      showErr(err.message);
      return false;
    }
  };

  document.getElementById("rd-print").addEventListener("click", () => window.print());
  document.getElementById("rd-cancel")?.addEventListener("click", async () => {
    if (!(await confirmDialog(`Durchlauf „${run.title}“ abbrechen? Die Schritte bleiben erhalten, können aber nicht mehr bearbeitet werden, bis der Durchlauf wieder aufgenommen wird.`, { confirmLabel: "Abbrechen bestätigen" }))) return;
    if (await patchRun({ status: "abgebrochen" })) renderRunDetail(run.id);
  });
  document.getElementById("rd-resume")?.addEventListener("click", async () => {
    if (await patchRun({ status: "offen" })) renderRunDetail(run.id);
  });
  document.getElementById("rd-delete")?.addEventListener("click", async () => {
    if (!(await confirmDialog(`Durchlauf „${run.title}“ samt Nachweis endgültig löschen?`))) return;
    try {
      await api(`/api/runs/${run.id}`, { method: "DELETE" });
      navigate("#/runs");
    } catch (err) {
      showErr(err.message);
    }
  });
  document.getElementById("rd-assignee").addEventListener("change", async (e) => {
    if (await patchRun({ assignee: e.target.value })) renderRunDetail(run.id);
  });
  document.getElementById("rd-due").addEventListener("change", async (e) => {
    if (await patchRun({ dueAt: dayToDueAt(e.target.value) })) renderRunDetail(run.id);
  });
  const ticketEl = document.getElementById("rd-ticket");
  ticketEl.addEventListener("blur", async () => {
    if (ticketEl.value.trim() === (run.ticketRef || "")) return;
    if (await patchRun({ ticketRef: ticketEl.value })) renderRunDetail(run.id);
  });
  const notes = document.getElementById("rd-notes");
  notes.addEventListener("blur", async () => {
    if (notes.value.trim() === (run.notes || "")) return;
    const status = document.getElementById("rd-notes-status");
    if (await patchRun({ notes: notes.value })) {
      run.notes = notes.value.trim();
      status.textContent = "Gespeichert.";
      setTimeout(() => (status.textContent = "Wird beim Verlassen des Feldes gespeichert."), 1500);
    }
  });

  const stepById = (id) => run.steps.find((s) => s.id === id);
  view.querySelectorAll(".step-check").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const stepId = Number(cb.dataset.step);
      const step = stepById(stepId);
      const body = { done: cb.checked };
      if (!cb.checked && step && (step.done || step.skipped)) {
        const reason = await askReopenReason(step);
        if (reason == null) {
          cb.checked = true;
          return;
        }
        body.reason = reason;
      }
      const ok = await patchStep(stepId, body);
      if (!ok) cb.checked = !cb.checked;
    });
  });
  view.querySelectorAll(".step-reopen").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const stepId = Number(btn.dataset.step);
      const reason = await askReopenReason(stepById(stepId));
      if (reason != null) patchStep(stepId, { done: false, reason });
    })
  );
  view.querySelectorAll(".step-skip").forEach((btn) =>
    btn.addEventListener("click", () => {
      const stepId = Number(btn.dataset.step);
      openSkipDialog(run, stepId, btn.dataset.required === "1", () => renderRunDetail(run.id, { focusId: `step-${stepId}` }));
    })
  );
  view.querySelectorAll(".step-note-input").forEach((ta) => {
    const status = document.getElementById(`note-status-${ta.dataset.step}`);
    const original = ta.value;
    ta.addEventListener("blur", async () => {
      if (ta.value.trim() === original.trim()) return;
      showErr("");
      const save = api(`/api/runs/${run.id}/steps/${ta.dataset.step}`, { method: "PATCH", body: { note: ta.value } });
      pendingNoteSaves.add(save);
      try {
        await save;
        status.textContent = "Notiz gespeichert.";
        setTimeout(() => (status.textContent = ""), 1500);
      } catch (err) {
        status.textContent = err.message;
      } finally {
        pendingNoteSaves.delete(save);
      }
    });
  });
}

// onSaved wird nach erfolgreichem Speichern aufgerufen — die Listenansicht zeichnet den Durchlauf
// neu, der Arbeitsmodus bleibt auf dem Schritt bzw. geht zum nächsten weiter.
function openSkipDialog(run, stepId, required, onSaved) {
  const step = run.steps.find((s) => s.id === stepId);
  const overlay = openDialog(`
    <h2>Schritt überspringen</h2>
    <p>${escapeHtml(step ? step.title : "")}</p>
    <form id="skip-form" novalidate>
      ${field(
        `<label for="skip-reason">Begründung${required ? " *" : ""}</label>`,
        `<textarea id="skip-reason" rows="3" maxlength="500" ${required ? "required minlength=\"5\"" : ""} placeholder="Warum entfällt dieser Schritt?"></textarea><span class="hint">${required ? "Pflichtschritt: eine Begründung mit mindestens 5 Zeichen ist erforderlich und erscheint im Nachweis." : "Optional. Erscheint im Nachweis."}</span>`
      )}
      <p id="skip-error" class="field-error" aria-live="polite"></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="skip-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Als übersprungen markieren</button>
      </div>
    </form>
  `);
  overlay.querySelector("#skip-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#skip-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const reason = overlay.querySelector("#skip-reason").value.trim();
    const errEl = overlay.querySelector("#skip-error");
    if (required && reason.length < 5) {
      errEl.textContent = "Begründung mit mindestens 5 Zeichen erforderlich.";
      overlay.querySelector("#skip-reason").setAttribute("aria-invalid", "true");
      return;
    }
    try {
      await api(`/api/runs/${run.id}/steps/${stepId}`, { method: "PATCH", body: { skipped: true, skipReason: reason } });
      overlay.close();
      onSaved();
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
}

// --- Vorlagen ----------------------------------------------------------------------------------
let showArchived = false;

async function renderTemplates() {
  const gen = renderGen;
  const templates = await loadTemplates(true);
  if (isStale(gen)) return;
  const shown = showArchived ? templates : templates.filter((t) => !t.archived);
  const archivedCount = templates.filter((t) => t.archived).length;

  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-4);">
      ${archivedCount ? `<button type="button" class="chip" id="tpl-show-archived" aria-pressed="${showArchived}">Archivierte anzeigen <span class="chip-count">${archivedCount}</span></button>` : ""}
      <span class="spacer"></span>
      <button class="btn btn-primary" id="add-template-btn" data-perm="runbooks.vorlagen">+ Vorlage</button>
    </div>
    <div id="templates-body"></div>
  `;
  document.getElementById("tpl-show-archived")?.addEventListener("click", () => {
    showArchived = !showArchived;
    renderTemplates();
  });
  document.getElementById("add-template-btn").addEventListener("click", () => navigate("#/templates/new"));

  const body = document.getElementById("templates-body");
  if (shown.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Noch keine Vorlagen</h2><p>Eine Vorlage ist die Schrittliste eines wiederkehrenden Ablaufs — mit Rolle, Pflichtkennzeichen und geschätzter Dauer je Schritt. Aus ihr werden Durchläufe gestartet.</p><button class="btn btn-primary" id="empty-new-template" data-perm="runbooks.vorlagen">Erste Vorlage anlegen</button></div>`;
    document.getElementById("empty-new-template").addEventListener("click", () => navigate("#/templates/new"));
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Vorlagen</caption>
    <thead><tr><th scope="col">Name</th><th scope="col">Kategorie</th><th scope="col" class="num">Schritte</th><th scope="col" class="num">Pflicht</th><th scope="col" class="num">Dauer</th><th scope="col" class="num">Version</th><th scope="col" class="num">Durchläufe</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${shown
      .map(
        (t) => `<tr>
      <td><a class="row-link" href="#/templates/${t.id}">${escapeHtml(t.name)}</a>${t.description ? `<span class="row-sub">${escapeHtml(t.description.length > 90 ? t.description.slice(0, 90) + "…" : t.description)}</span>` : ""}</td>
      <td>${escapeHtml(t.category || "—")}</td>
      <td class="num">${t.stepCount}</td>
      <td class="num">${t.requiredCount}</td>
      <td class="num">${fmtMinutes(t.estimateMinutes) || "—"}</td>
      <td class="num">v${t.version}</td>
      <td class="num">${t.runCount}</td>
      <td>${t.archived ? `<span class="badge">– Archiviert</span>` : `<span class="badge badge-ok">✓ Aktiv</span>`}</td>
      <td class="actions">${t.archived ? "" : `<button class="btn btn-ghost btn-sm tpl-start" data-perm="runbooks.ausfuehren" data-id="${t.id}">Durchlauf starten</button>`}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".tpl-start").forEach((btn) => btn.addEventListener("click", () => openNewRunDialog({ templateId: Number(btn.dataset.id) })));
}

// Editor-Zustand: die Schrittliste lebt im Speicher; Eingaben aktualisieren sie direkt, nur
// Hinzufügen/Entfernen/Verschieben zeichnet die Tabelle neu (und setzt den Fokus wieder).
let editorSteps = [];

function emptyStep() {
  return { title: "", description: "", role: "", required: true, estimate_minutes: "" };
}

// Serverfehler auf das Feld zurückführen, das ihn ausgelöst hat ("Schritt 3: …" bzw. "Name …").
function fieldForError(message) {
  const step = /Schritt (\d+):/.exec(message);
  if (step) return document.querySelector(`#steps-body tr[data-index="${Number(step[1]) - 1}"] input[data-field="title"]`);
  if (/^Name/.test(message)) return document.getElementById("tf-name");
  return null;
}

// id: null = neue Vorlage; sonst eine ID aus dem Hash (kann unbekannt sein).
async function renderTemplateEditor(id) {
  const gen = renderGen;
  let tpl = null;
  if (id !== null) {
    try {
      tpl = await api(`/api/templates/${id}`);
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
    if (!tpl) {
      if (!isStale(gen)) view.innerHTML = notFoundHtml("Vorlage", "#/templates", "Zu den Vorlagen");
      return;
    }
  }
  await loadTemplates(true);
  if (isStale(gen)) return;
  editorSteps = tpl ? tpl.steps.map((s) => ({ title: s.title, description: s.description || "", role: s.role || "", required: !!s.required, estimate_minutes: s.estimate_minutes ?? "" })) : [emptyStep()];
  const readOnly = !!(tpl && tpl.archived) || !can("runbooks.vorlagen");

  view.innerHTML = `
    <p><a href="#/templates">← Alle Vorlagen</a></p>
    <form id="tpl-form" class="card" novalidate>
      <div class="card-head">
        <h2>${tpl ? `Vorlage bearbeiten <span class="muted">v${tpl.version}</span>` : "Neue Vorlage"}</h2>
        ${tpl ? `<div class="cluster">
          ${tpl.archived ? `<span class="badge">– Archiviert</span>` : ""}
          <button type="button" class="btn btn-ghost btn-sm" id="tpl-versions">Versionshistorie</button>
          <button type="button" class="btn btn-ghost btn-sm" id="tpl-duplicate" data-perm="runbooks.vorlagen">Duplizieren</button>
          <button type="button" class="btn btn-ghost btn-sm" id="tpl-archive" data-perm="runbooks.vorlagen">${tpl.archived ? "Reaktivieren" : "Archivieren"}</button>
        </div>` : ""}
      </div>
      ${readOnly ? `<div class="callout callout-warn" style="margin-bottom:var(--space-4);">${can("runbooks.vorlagen") ? "Archivierte Vorlage — nur lesbar. Zum Bearbeiten reaktivieren oder duplizieren." : "Nur lesbar — Vorlagen bearbeiten erfordert das Recht „Vorlagen anlegen, bearbeiten und archivieren“ (Einstellungen → Rollen)."}</div>` : ""}
      <fieldset class="field-group" ${readOnly ? "disabled" : ""}>
        <div class="field-row">
          ${field(`<label for="tf-name">Name *</label>`, `<input id="tf-name" required maxlength="120" value="${escapeHtml(tpl ? tpl.name : "")}" placeholder="z. B. Mitarbeiter-Onboarding">`)}
          ${field(`<label for="tf-category">Kategorie</label>`, `<input id="tf-category" maxlength="60" list="tf-category-list" value="${escapeHtml(tpl ? tpl.category : "")}" placeholder="z. B. Personal, Wartung"><datalist id="tf-category-list">${[...new Set(templatesCache.map((t) => t.category).filter(Boolean))].map((c) => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>`)}
        </div>
        ${field(`<label for="tf-description">Beschreibung</label>`, `<textarea id="tf-description" rows="2" maxlength="2000" placeholder="Wofür ist dieser Ablauf, wann wird er gestartet?">${escapeHtml(tpl ? tpl.description : "")}</textarea>`)}
      </fieldset>

      <h3>Schritte</h3>
      <div class="table-wrap"><table class="data-table steps-editor" id="steps-table">
        <caption class="sr-only">Schritte der Vorlage</caption>
        <thead><tr><th scope="col" class="col-num">#</th><th scope="col" class="col-title">Titel *</th><th scope="col" class="col-desc">Beschreibung</th><th scope="col" class="col-role">Rolle</th><th scope="col" class="col-min">Minuten</th><th scope="col" class="col-req">Pflicht</th><th scope="col" class="col-tools"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody id="steps-body"></tbody>
      </table></div>
      ${readOnly ? "" : `<div class="cluster" style="margin-top:var(--space-3);"><button type="button" class="btn btn-ghost btn-sm" id="step-add">${ICON_PLUS} Schritt hinzufügen</button><span class="editor-hint">Tastatur in einer Zeile: <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> verschieben, <kbd>Alt</kbd>+<kbd>Entf</kbd> entfernen, <kbd>Alt</kbd>+<kbd>N</kbd> Schritt darunter einfügen.</span></div>`}
      <p id="tf-error" class="field-error" aria-live="polite" style="margin-top:var(--space-3);"></p>
      ${readOnly ? "" : `<div class="actions" style="margin-top:var(--space-4); display:flex; gap:var(--space-2); justify-content:flex-end;">
        <button type="button" class="btn btn-ghost" id="tf-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${tpl ? "Speichern" : "Vorlage anlegen"}</button>
      </div>`}
    </form>
    ${tpl ? `<div id="sched-section"></div>` : ""}
  `;
  renderStepsTable(readOnly);
  if (tpl) loadScheduleSection(tpl);

  document.getElementById("step-add")?.addEventListener("click", () => {
    editorSteps.push(emptyStep());
    renderStepsTable(readOnly, { focus: { index: editorSteps.length - 1, field: "title" } });
  });
  document.getElementById("tf-cancel")?.addEventListener("click", () => navigate("#/templates"));
  document.getElementById("tpl-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (readOnly) return;
    const errEl = document.getElementById("tf-error");
    errEl.textContent = "";
    const body = {
      name: document.getElementById("tf-name").value,
      category: document.getElementById("tf-category").value,
      description: document.getElementById("tf-description").value,
      steps: editorSteps.map((s) => ({ ...s, estimate_minutes: s.estimate_minutes === "" ? null : Number(s.estimate_minutes) })),
    };
    const submitBtn = ev.target.querySelector('button[type="submit"]');
    submitBtn.classList.add("is-busy");
    try {
      if (tpl) await api(`/api/templates/${tpl.id}`, { method: "PUT", body });
      else await api("/api/templates", { method: "POST", body });
      navigate("#/templates");
    } catch (err) {
      errEl.textContent = err.message;
      view.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute("aria-invalid"));
      const bad = fieldForError(err.message);
      if (bad) {
        bad.setAttribute("aria-invalid", "true");
        bad.focus();
      }
    } finally {
      submitBtn.classList.remove("is-busy");
    }
  });

  if (tpl) {
    document.getElementById("tpl-versions").addEventListener("click", () => openVersionsDialog(tpl));
    document.getElementById("tpl-duplicate").addEventListener("click", async () => {
      try {
        const copy = await api(`/api/templates/${tpl.id}/duplicate`, { method: "POST" });
        navigate(`#/templates/${copy.id}`);
      } catch (err) {
        document.getElementById("tf-error").textContent = err.message;
      }
    });
    document.getElementById("tpl-archive").addEventListener("click", async () => {
      const archive = !tpl.archived;
      if (archive && !(await confirmDialog("Vorlage archivieren? Laufende Durchläufe bleiben unverändert; neue Durchläufe können aus ihr nicht mehr gestartet werden.", { confirmLabel: "Archivieren" }))) return;
      try {
        await api(`/api/templates/${tpl.id}/archive`, { method: "PATCH", body: { archived: archive } });
        // Beim Reaktivieren bleibt der Hash gleich; navigate() zeichnet dann selbst neu.
        navigate(archive ? "#/templates" : `#/templates/${tpl.id}`);
      } catch (err) {
        document.getElementById("tf-error").textContent = err.message;
      }
    });
  }
}

function renderStepsTable(readOnly, { focus } = {}) {
  const body = document.getElementById("steps-body");
  const dis = readOnly ? "disabled" : "";
  body.innerHTML = editorSteps
    .map(
      (s, i) => `<tr data-index="${i}">
      <td class="col-num">${i + 1}</td>
      <td class="col-title"><label class="sr-only" for="st-title-${i}">Titel Schritt ${i + 1}</label><input id="st-title-${i}" data-field="title" maxlength="200" required value="${escapeHtml(s.title)}" ${dis}></td>
      <td class="col-desc"><label class="sr-only" for="st-desc-${i}">Beschreibung Schritt ${i + 1}</label><textarea id="st-desc-${i}" data-field="description" rows="1" maxlength="2000" ${dis}>${escapeHtml(s.description)}</textarea></td>
      <td class="col-role"><label class="sr-only" for="st-role-${i}">Rolle Schritt ${i + 1}</label><input id="st-role-${i}" data-field="role" maxlength="60" value="${escapeHtml(s.role)}" ${dis}></td>
      <td class="col-min"><label class="sr-only" for="st-min-${i}">Minuten Schritt ${i + 1}</label><input id="st-min-${i}" data-field="estimate_minutes" type="number" min="0" max="100000" step="1" inputmode="numeric" value="${escapeHtml(String(s.estimate_minutes ?? ""))}" ${dis}></td>
      <td class="col-req"><label class="sr-only" for="st-req-${i}">Pflicht Schritt ${i + 1}</label><input id="st-req-${i}" data-field="required" type="checkbox" ${s.required ? "checked" : ""} ${dis}></td>
      <td class="col-tools">${readOnly ? "" : `
        <button type="button" class="btn-icon step-up" data-index="${i}" title="Nach oben" aria-label="Schritt ${i + 1} nach oben" ${i === 0 ? "disabled" : ""}>${ICON_UP}</button>
        <button type="button" class="btn-icon step-down" data-index="${i}" title="Nach unten" aria-label="Schritt ${i + 1} nach unten" ${i === editorSteps.length - 1 ? "disabled" : ""}>${ICON_DOWN}</button>
        <button type="button" class="btn-icon step-remove" data-index="${i}" title="Entfernen" aria-label="Schritt ${i + 1} entfernen">${ICON_TRASH}</button>`}</td>
    </tr>`
    )
    .join("");
  if (readOnly) return;

  body.querySelectorAll("input, textarea").forEach((el) => {
    const f = el.dataset.field;
    el.addEventListener(f === "required" ? "change" : "input", () => {
      const i = Number(el.closest("tr").dataset.index);
      editorSteps[i][f] = f === "required" ? el.checked : el.value;
    });
    // Nur „reines“ Alt: AltGr meldet sich unter Windows als Ctrl+Alt und tippt Zeichen wie @ oder €;
    // Alt+Buchstabe liefert auf macOS ein Sonderzeichen bzw. `key: "Dead"`, deshalb `code`.
    el.addEventListener("keydown", (ev) => {
      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const i = Number(el.closest("tr").dataset.index);
      if (ev.key === "ArrowUp") { ev.preventDefault(); moveStep(i, -1, f); }
      else if (ev.key === "ArrowDown") { ev.preventDefault(); moveStep(i, 1, f); }
      else if (ev.key === "Delete") { ev.preventDefault(); removeStep(i, f); }
      else if (ev.code === "KeyN") { ev.preventDefault(); insertStepAfter(i); }
    });
  });
  body.querySelectorAll(".step-up").forEach((b) => b.addEventListener("click", () => moveStep(Number(b.dataset.index), -1, null, "up")));
  body.querySelectorAll(".step-down").forEach((b) => b.addEventListener("click", () => moveStep(Number(b.dataset.index), 1, null, "down")));
  body.querySelectorAll(".step-remove").forEach((b) => b.addEventListener("click", () => removeStep(Number(b.dataset.index), null, "remove")));

  if (focus) {
    const row = body.querySelector(`tr[data-index="${focus.index}"]`);
    if (row) {
      row.classList.add("is-moved");
      const target = focus.field ? row.querySelector(`[data-field="${focus.field}"]`) : row.querySelector(`.step-${focus.button}:not(:disabled)`) || row.querySelector(`[data-field="title"]`);
      target?.focus();
    }
  }
}
function moveStep(i, dir, fieldToFocus, button) {
  const j = i + dir;
  if (j < 0 || j >= editorSteps.length) return;
  [editorSteps[i], editorSteps[j]] = [editorSteps[j], editorSteps[i]];
  renderStepsTable(false, { focus: { index: j, field: fieldToFocus, button } });
}
function removeStep(i, fieldToFocus, button) {
  if (editorSteps.length === 1) {
    editorSteps[0] = emptyStep();
    renderStepsTable(false, { focus: { index: 0, field: "title" } });
    return;
  }
  editorSteps.splice(i, 1);
  const idx = Math.min(i, editorSteps.length - 1);
  renderStepsTable(false, { focus: { index: idx, field: fieldToFocus, button } });
}
function insertStepAfter(i) {
  editorSteps.splice(i + 1, 0, emptyStep());
  renderStepsTable(false, { focus: { index: i + 1, field: "title" } });
}

async function openVersionsDialog(tpl) {
  const data = await api(`/api/templates/${tpl.id}/versions`);
  const overlay = openDialog(
    `
    <h2>Versionshistorie: ${escapeHtml(tpl.name)}</h2>
    <p class="muted">Jede Änderung an den Schritten erzeugt eine neue Version. Ein Durchlauf behält die Version, mit der er gestartet wurde.</p>
    <div class="version-list">
      ${data.versions
        .map(
          (v) => `<details ${v.version === data.currentVersion ? "open" : ""}>
        <summary>Version ${v.version}${v.version === data.currentVersion ? " (aktuell)" : ""} — ${v.stepCount} Schritte, ${fmtDate(v.createdAt)}</summary>
        <ol>${v.steps.map((s) => `<li>${escapeHtml(s.title)}${s.required ? " <span class=\"muted\">(Pflicht)</span>" : ""}${s.role ? ` <span class="muted">— ${escapeHtml(s.role)}</span>` : ""}</li>`).join("")}</ol>
      </details>`
        )
        .join("")}
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="ver-close">Schließen</button></div>
  `,
    { wide: true }
  );
  overlay.querySelector("#ver-close").addEventListener("click", () => overlay.close());
}

// --- Kunden ------------------------------------------------------------------------------------
// Stammdaten kommen ab jetzt aus dem zentralen Kundenstamm (customers.<domain>); diese Tabelle ist
// nur noch der Cache. Anlegen/Umbenennen/Löschen laufen über sync.* im Server, Löschen ist dort ein
// Soft-Delete (Kunde wird "inaktiv", nicht entfernt) — bestehende Datensätze zeigen ihn weiter an.
let showInactiveCustomers = false;

async function renderCustomers() {
  const gen = renderGen;
  await loadCustomers();
  if (isStale(gen)) return;
  const active = customersCache.filter((c) => c.active);
  const visible = showInactiveCustomers ? customersCache : active;
  view.innerHTML = `
    <section class="card">
      <form id="customer-add-form" class="toolbar" novalidate style="margin-bottom:var(--space-2);">
        <label class="sr-only" for="customer-name">Neuer Kunde</label>
        <input id="customer-name" required maxlength="120" placeholder="Neuer Kunde, z. B. Kunde Beispiel GmbH" style="max-width:360px;">
        <button type="submit" class="btn btn-primary">Anlegen</button>
        <span class="spacer"></span>
        <span class="muted">${active.length} ${active.length === 1 ? "Kunde" : "Kunden"}</span>
      </form>
      <p class="hint" style="margin-top:0;margin-bottom:var(--space-4);">Adresse und Ansprechpartner pflegst du im Kundenstamm.</p>
      <p id="customer-error" class="field-error" aria-live="polite"></p>
      <label class="toolbar" style="margin-bottom:var(--space-3);gap:var(--space-2);">
        <input type="checkbox" id="customer-show-inactive" ${showInactiveCustomers ? "checked" : ""}>
        Auch inaktive anzeigen
      </label>
      <div id="customers-body"></div>
    </section>
  `;
  const errEl = document.getElementById("customer-error");
  document.getElementById("customer-add-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    errEl.textContent = "";
    try {
      await api("/api/customers", { method: "POST", body: { name: document.getElementById("customer-name").value } });
      renderCustomers();
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
  document.getElementById("customer-show-inactive").addEventListener("change", (ev) => {
    showInactiveCustomers = ev.target.checked;
    renderCustomers();
  });
  const body = document.getElementById("customers-body");
  if (visible.length === 0) {
    body.innerHTML = customersCache.length === 0
      ? `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Kunden ordnen Durchläufe zu — etwa „Onboarding bei Musterbau GmbH“. Der Name genügt; alles Weitere pflegst du im Kundenstamm.</p></div>`
      : `<div class="empty-state"><h2>Keine aktiven Kunden</h2><p>Alle vorhandenen Kunden sind inaktiv.</p></div>`;
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Kunden</caption>
    <thead><tr><th scope="col">Nummer</th><th scope="col">Name</th><th scope="col">Status</th><th scope="col" class="num">Durchläufe</th><th scope="col">Angelegt</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${visible
      .map(
        (c) => `<tr>
      <td>${escapeHtml(c.number || "—")}</td>
      <td>${escapeHtml(c.name)}</td>
      <td>${c.active ? "" : `<span class="badge">✕ im Papierkorb</span>`}</td>
      <td class="num">${c.runCount}</td>
      <td>${fmtDay(c.createdAt)}</td>
      <td class="actions">
        <button type="button" class="btn btn-ghost btn-sm cust-runs" data-id="${c.id}">Durchläufe</button>
        <button type="button" class="btn btn-ghost btn-sm cust-rename" data-perm="customers.bearbeiten" data-id="${c.id}">Umbenennen</button>
        ${c.active ? `<button type="button" class="btn btn-danger btn-sm cust-delete" data-perm="customers.deaktivieren" data-id="${c.id}">Löschen</button>` : ""}
        ${c.centralId ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(window.stack.url("customers") + "#/kunden/" + c.centralId)}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>` : ""}
      </td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".cust-runs").forEach((b) =>
    b.addEventListener("click", () => {
      runsFilter = { ...emptyRunsFilter(), customerId: b.dataset.id };
      navigate("#/runs");
    })
  );
  body.querySelectorAll(".cust-rename").forEach((b) => b.addEventListener("click", () => openRenameCustomerDialog(customersCache.find((c) => String(c.id) === b.dataset.id))));
  body.querySelectorAll(".cust-delete").forEach((b) =>
    b.addEventListener("click", async () => {
      const c = customersCache.find((x) => String(x.id) === b.dataset.id);
      const msg = c.runCount
        ? `Kunde „${c.name}“ löschen? ${c.runCount} Durchläufe bleiben erhalten, aber verschwinden aus Listen und Kennzahlen — der Kunde landet danach im ganzen Stack im Papierkorb (30 Tage, dann endgültig).`
        : `Kunde „${c.name}“ löschen? Er landet danach im ganzen Stack im Papierkorb (30 Tage, dann endgültig).`;
      if (!(await confirmDialog(msg))) return;
      try {
        await api(`/api/customers/${c.id}`, { method: "DELETE" });
        renderCustomers();
      } catch (err) {
        errEl.textContent = err.message;
      }
    })
  );
}

function openRenameCustomerDialog(c) {
  const overlay = openDialog(`
    <h2>Kunde umbenennen</h2>
    <form id="rename-form" novalidate>
      ${field(`<label for="rn-name">Name *</label>`, `<input id="rn-name" required maxlength="120" value="${escapeHtml(c.name)}">`)}
      <p id="rn-error" class="field-error" aria-live="polite"></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rn-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#rn-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#rename-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      await api(`/api/customers/${c.id}`, { method: "PUT", body: { name: overlay.querySelector("#rn-name").value } });
      overlay.close();
      renderCustomers();
    } catch (err) {
      overlay.querySelector("#rn-error").textContent = err.message;
    }
  });
}

// --- Automatisierung: Zeitpläne (Durchläufe automatisch starten) und Regeln Kategorie → Vorlage ---
const INTERVAL_UI = { woechentlich: "Wöchentlich", monatlich: "Monatlich", quartal: "Quartalsweise", jaehrlich: "Jährlich" };
const WEEKDAY_UI = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };
const MONTH_UI = { 1: "Januar", 2: "Februar", 3: "März", 4: "April", 5: "Mai", 6: "Juni", 7: "Juli", 8: "August", 9: "September", 10: "Oktober", 11: "November", 12: "Dezember" };

function scheduleTableHtml(schedules, { showTemplate } = {}) {
  if (schedules.length === 0) return `<p class="muted">${showTemplate ? "Kein Zeitplan angelegt." : "Kein Zeitplan — dieser Durchlauf wird nur von Hand gestartet."}</p>`;
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Zeitpläne</caption>
    <thead><tr>${showTemplate ? `<th scope="col">Vorlage</th>` : ""}<th scope="col">Takt</th><th scope="col">Kunden</th><th scope="col">Zuständig</th><th scope="col">Frist</th><th scope="col">Nächster Termin</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${schedules
      .map(
        (s) => `<tr data-id="${s.id}">
      ${showTemplate ? `<td>${escapeHtml(s.templateName || "—")}${s.templateArchived ? ` <span class="badge">– archiviert</span>` : ""}</td>` : ""}
      <td>${escapeHtml(s.rhythm)}</td>
      <td>${escapeHtml(s.customers.map((c) => c.name).join(", ") || "—")}</td>
      <td>${s.assignee ? `${s.assigneeKind === "group" ? "Gruppe " : ""}${escapeHtml(s.assignee)}` : "—"}</td>
      <td>${s.dueDays} ${s.dueDays === 1 ? "Tag" : "Tage"}${s.skipIfOpen ? `<span class="row-sub">kein Start, solange der vorige offen ist</span>` : ""}</td>
      <td>${fmtDay(s.nextRunAt)}${(s.skipped || []).map((k) => `<span class="row-sub status-warn">! ${escapeHtml(k.customerName)}: Termin ${fmtDay(k.dueAt)} übersprungen — <a href="#/runs/${k.runId}">vorheriger Durchlauf</a> noch offen</span>`).join("")}</td>
      <td>${s.active ? `<span class="badge badge-ok">✓ Aktiv</span>` : `<span class="badge">– Pausiert</span>`}</td>
      <td class="actions">
        <button type="button" class="btn btn-ghost btn-sm sched-edit" data-perm="runbooks.automatik" data-id="${s.id}">Bearbeiten</button>
        <button type="button" class="btn btn-ghost btn-sm sched-toggle" data-perm="runbooks.automatik" data-id="${s.id}" data-active="${s.active ? 1 : 0}">${s.active ? "Pausieren" : "Aktivieren"}</button>
        <button type="button" class="btn btn-danger btn-sm sched-delete" data-perm="runbooks.automatik" data-id="${s.id}">Löschen</button>
      </td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

// Wired in zwei Kontexten: im Vorlagen-Editor (eine Vorlage, templateId fest) und im Reiter
// "Automatisierung" (Liste "Geplant" über alle Vorlagen, templateId kommt aus jedem Zeitplan
// selbst). `schedules` hält die zuletzt geladenen Zeilen für die Bearbeiten-Dialoge.
function wireScheduleActions(container, schedules, onChanged) {
  container.querySelectorAll(".sched-edit").forEach((b) =>
    b.addEventListener("click", () => {
      const s = schedules.find((x) => x.id === Number(b.dataset.id));
      if (s) openScheduleDialog({ templateId: s.templateId, templateName: s.templateName, existing: s, onSaved: onChanged });
    })
  );
  container.querySelectorAll(".sched-toggle").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api(`/api/schedules/${b.dataset.id}`, { method: "PATCH", body: { active: b.dataset.active !== "1" } });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
  container.querySelectorAll(".sched-delete").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await confirmDialog("Zeitplan löschen? Bereits gestartete Durchläufe bleiben erhalten."))) return;
      try {
        await api(`/api/schedules/${b.dataset.id}`, { method: "DELETE" });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
}

// Zeitplan-Abschnitt im Vorlagen-Editor (renderTemplateEditor ruft dies nur für eine gespeicherte
// Vorlage auf — bei "Neue Vorlage" gibt es noch keine templateId, an die sich ein Zeitplan binden
// könnte).
async function loadScheduleSection(tpl) {
  const section = document.getElementById("sched-section");
  if (!section) return;
  let schedules = [];
  try {
    schedules = (await api(`/api/templates/${tpl.id}/schedules`)).schedules;
  } catch {
    section.innerHTML = `<section class="card"><h2>Zeitplan</h2><p class="field-error">Zeitplan konnte nicht geladen werden.</p></section>`;
    return;
  }
  const draw = () => {
    section.innerHTML = `<section class="card">
      <div class="card-head"><h2>Zeitplan</h2><button type="button" class="btn btn-primary btn-sm" id="sched-add" data-perm="runbooks.automatik">+ Zeitplan</button></div>
      <p class="hint" style="margin-top:0;">Legt automatisch einen Durchlauf an — monatlich, wöchentlich, quartalsweise oder jährlich, für eine Auswahl von Kunden.</p>
      ${scheduleTableHtml(schedules)}
    </section>`;
    document.getElementById("sched-add").addEventListener("click", () =>
      openScheduleDialog({ templateId: tpl.id, templateName: tpl.name, onSaved: reload })
    );
    wireScheduleActions(section, schedules, reload);
  };
  const reload = async () => {
    schedules = (await api(`/api/templates/${tpl.id}/schedules`)).schedules;
    draw();
  };
  draw();
}

function ruleTableHtml(rules) {
  if (rules.length === 0) return `<p class="muted">Noch keine Regel. Eine Regel schlägt im Service Desk bei passender Kategorie an, einen Durchlauf zu starten.</p>`;
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Regeln Ticket-Kategorie → Vorlage</caption>
    <thead><tr><th scope="col">Ticket-Kategorie</th><th scope="col">Vorlage</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rules
      .map(
        (r) => `<tr data-id="${r.id}">
      <td>${escapeHtml(r.category)}</td>
      <td>${escapeHtml(r.templateName || "—")}${r.templateArchived ? ` <span class="badge">– archiviert</span>` : ""}</td>
      <td>${r.active ? `<span class="badge badge-ok">✓ Aktiv</span>` : `<span class="badge">– Aus</span>`}</td>
      <td class="actions">
        <button type="button" class="btn btn-ghost btn-sm rule-toggle" data-perm="runbooks.automatik" data-id="${r.id}" data-active="${r.active ? 1 : 0}">${r.active ? "Deaktivieren" : "Aktivieren"}</button>
        <button type="button" class="btn btn-danger btn-sm rule-delete" data-perm="runbooks.automatik" data-id="${r.id}">Löschen</button>
      </td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

async function renderAutomation() {
  const gen = renderGen;
  const [schedData, ruleData] = await Promise.all([api("/api/schedules"), api("/api/rules"), loadTemplates(false)]);
  if (isStale(gen)) return;
  view.innerHTML = `
    <section class="card">
      <div class="card-head"><h2>Geplant</h2><button type="button" class="btn btn-primary btn-sm" id="auto-add-schedule" data-perm="runbooks.automatik" ${templatesCache.length === 0 ? "disabled" : ""}>+ Zeitplan</button></div>
      <p class="hint" style="margin-top:0;">Automatisch gestartete Durchläufe je Vorlage, mit dem nächsten Termin. Zum Ändern der Schrittliste selbst zur Vorlage wechseln.</p>
      <div id="auto-schedules-body">${scheduleTableHtml(schedData.schedules, { showTemplate: true })}</div>
    </section>
    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Regeln: Ticket-Kategorie → Vorlage</h2><button type="button" class="btn btn-primary btn-sm" id="auto-add-rule" data-perm="runbooks.automatik" ${templatesCache.length === 0 ? "disabled" : ""}>+ Regel</button></div>
      <p class="hint" style="margin-top:0;">Passt die Kategorie eines Tickets, schlägt tickets in der Ticketakte vor, diese Vorlage zu starten — nie von selbst, erst auf Klick.</p>
      <div id="auto-rules-body">${ruleTableHtml(ruleData.rules)}</div>
    </section>
    ${can("runbooks.protokoll") ? `<section class="card" style="margin-top:var(--space-5);">
      <h2>Protokoll</h2>
      <p class="hint" style="margin-top:0;">Wer hat Zeitpläne, Regeln und Vorlagen wann geändert — neueste zuerst.</p>
      <div id="auto-log-body"><p class="muted">Wird geladen …</p></div>
    </section>` : ""}
  `;
  loadAutomationLog();
  const reloadSchedules = async () => {
    const data = await api("/api/schedules");
    const body = document.getElementById("auto-schedules-body");
    body.innerHTML = scheduleTableHtml(data.schedules, { showTemplate: true });
    wireScheduleActions(body, data.schedules, reloadSchedules);
    loadAutomationLog();
  };
  const reloadRules = async () => {
    const data = await api("/api/rules");
    const body = document.getElementById("auto-rules-body");
    body.innerHTML = ruleTableHtml(data.rules);
    wireRuleActions(body, data.rules, reloadRules);
    loadAutomationLog();
  };
  wireScheduleActions(document.getElementById("auto-schedules-body"), schedData.schedules, reloadSchedules);
  wireRuleActions(document.getElementById("auto-rules-body"), ruleData.rules, reloadRules);
  document.getElementById("auto-add-schedule").addEventListener("click", () => openScheduleDialog({ onSaved: reloadSchedules }));
  document.getElementById("auto-add-rule").addEventListener("click", () => openRuleDialog({ onSaved: reloadRules }));
}

const AUDIT_ENTITY_LABELS = { template: "Vorlage", schedule: "Zeitplan", rule: "Regel" };
const AUDIT_ACTION_LABELS = {
  template_updated: "geändert", template_archived: "archiviert", template_restored: "wiederhergestellt",
  schedule_created: "angelegt", schedule_updated: "geändert", schedule_deleted: "gelöscht",
  rule_created: "angelegt", rule_enabled: "aktiviert", rule_disabled: "deaktiviert", rule_deleted: "gelöscht",
};
async function loadAutomationLog() {
  const body = document.getElementById("auto-log-body");
  if (!body) return;
  try {
    const { events } = await api("/api/audit-log?limit=50");
    body.innerHTML = events.length
      ? `<div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Protokoll der Automatisierung</caption>
        <thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Wer</th><th scope="col">Was</th></tr></thead>
        <tbody>${events.map((e) => `<tr><td>${fmtDate(e.at)}</td><td>${escapeHtml(e.actor || "—")}</td><td>${escapeHtml(AUDIT_ENTITY_LABELS[e.entity] || e.entity)} #${e.entityId} ${escapeHtml(AUDIT_ACTION_LABELS[e.action] || e.action)}${auditDiffHtml(e)}</td></tr>`).join("")}</tbody>
      </table></div>`
      : `<p class="muted">Noch keine Änderungen protokolliert.</p>`;
  } catch (err) {
    body.innerHTML = `<p class="field-error">Protokoll konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}

// Vorher/Nachher eines Protokolleintrags als kurze Liste „Feld: alt → neu“.
const AUDIT_FIELD_LABELS = {
  assignee: "Zuständig", dueAt: "Fällig", notes: "Notizen", subject: "Betreff", ticketRef: "Ticket", status: "Status",
  note: "Notiz", proof_url: "Nachweis-Link", skip_reason: "Grund", dueDays: "Frist (Tage)", skipIfOpen: "Stapelschutz",
  active: "Aktiv", customerIds: "Kunden", interval: "Takt", category: "Kategorie", name: "Name", version: "Version",
};
function auditValue(key, v) {
  if (v == null || v === "") return "—";
  if (key === "dueAt") return fmtDay(v);
  if (typeof v === "boolean") return v ? "ja" : "nein";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return "…";
  return String(v);
}
function auditDiffHtml(e) {
  const before = e.before && typeof e.before === "object" ? e.before : {};
  const after = e.after && typeof e.after === "object" ? e.after : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => AUDIT_FIELD_LABELS[k] && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  if (!keys.length) return "";
  return `<ul class="audit-diff">${keys
    .map((k) => `<li>${escapeHtml(AUDIT_FIELD_LABELS[k])}: ${k in before ? `<del>${escapeHtml(auditValue(k, before[k]))}</del> → ` : ""}${k in after ? `<ins>${escapeHtml(auditValue(k, after[k]))}</ins>` : "entfernt"}</li>`)
    .join("")}</ul>`;
}

function wireRuleActions(container, rules, onChanged) {
  container.querySelectorAll(".rule-toggle").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api(`/api/rules/${b.dataset.id}`, { method: "PATCH", body: { active: b.dataset.active !== "1" } });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
  container.querySelectorAll(".rule-delete").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await confirmDialog("Regel löschen?"))) return;
      try {
        await api(`/api/rules/${b.dataset.id}`, { method: "DELETE" });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
}

async function openRuleDialog({ existing, onSaved } = {}) {
  await loadTemplates(false);
  const overlay = openDialog(`
    <h2>${existing ? "Regel bearbeiten" : "Regel anlegen"}</h2>
    <form id="rule-form" novalidate>
      ${field(`<label for="rule-category">Ticket-Kategorie *</label>`, `<input id="rule-category" required maxlength="60" value="${escapeHtml(existing ? existing.category : "")}" placeholder="z. B. Neuer Mitarbeiter">`)}
      ${field(`<label for="rule-template">Vorlage *</label>`, `<select id="rule-template" required>${selectOptions(templatesCache.map((t) => ({ value: t.id, label: t.name })), existing ? existing.templateId : "")}</select>`)}
      <p id="rule-error" class="field-error" aria-live="polite"></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rule-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `);
  overlay.querySelector("#rule-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#rule-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const errEl = overlay.querySelector("#rule-error");
    errEl.textContent = "";
    const body = { category: overlay.querySelector("#rule-category").value, templateId: Number(overlay.querySelector("#rule-template").value) };
    try {
      if (existing) await api(`/api/rules/${existing.id}`, { method: "PATCH", body });
      else await api("/api/rules", { method: "POST", body });
      overlay.close();
      onSaved?.();
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
}

// templateId gesetzt (Aufruf aus dem Vorlagen-Editor) = Vorlage fest, sonst wählt der Dialog selbst
// eine aktive Vorlage aus (Aufruf aus dem Reiter "Automatisierung").
async function openScheduleDialog({ templateId, templateName, existing, onSaved } = {}) {
  await Promise.all([loadCustomers(), loadUsers()]);
  if (!templateId) await loadTemplates(false);
  const interval = existing ? existing.interval : "monatlich";
  const kind = existing ? existing.assigneeKind : "user";
  const overlay = openDialog(
    `
    <h2>${existing ? "Zeitplan bearbeiten" : "Zeitplan anlegen"}</h2>
    ${templateName ? `<p class="muted">Vorlage „${escapeHtml(templateName)}“</p>` : ""}
    <form id="sched-form" novalidate>
      ${templateId ? `<input type="hidden" id="sd-template" value="${templateId}">` : field(`<label for="sd-template">Vorlage *</label>`, `<select id="sd-template" required>${selectOptions(templatesCache.map((t) => ({ value: t.id, label: t.name })), existing ? existing.templateId : "")}</select>`)}
      ${field(`<label for="sd-interval">Takt *</label>`, `<select id="sd-interval" required>${selectOptions(Object.entries(INTERVAL_UI).map(([value, label]) => ({ value, label })), interval)}</select>`)}
      <div class="field-row" id="sd-weekday-row" ${interval === "woechentlich" ? "" : "hidden"}>
        ${field(`<label for="sd-weekday">Wochentag *</label>`, `<select id="sd-weekday">${selectOptions(Object.entries(WEEKDAY_UI).map(([value, label]) => ({ value, label })), existing ? existing.weekday : 1)}</select>`)}
      </div>
      <div class="field-row" id="sd-day-row" ${interval === "woechentlich" ? "hidden" : ""}>
        ${field(`<label for="sd-day">Tag im Monat *</label>`, `<input id="sd-day" type="number" min="1" max="31" value="${existing && existing.dayOfMonth ? existing.dayOfMonth : 1}">`)}
        <div class="field" id="sd-month-wrap" ${interval === "jaehrlich" ? "" : "hidden"}>
          <label for="sd-month">Monat *</label>
          <select id="sd-month">${selectOptions(Object.entries(MONTH_UI).map(([value, label]) => ({ value, label })), existing ? existing.month : 1)}</select>
        </div>
      </div>
      <div class="field-row">
        ${field(`<label for="sd-kind">Zuständig</label>`, `<select id="sd-kind">${selectOptions([{ value: "user", label: "Person" }, { value: "group", label: "Gruppe" }], kind)}</select>`)}
        <div class="field" id="sd-assignee-user-wrap" ${kind === "group" ? "hidden" : ""}>
          <label for="sd-assignee-user">Person</label>
          <select id="sd-assignee-user">${assigneeOptions(existing && existing.assigneeKind !== "group" ? existing.assignee : "")}</select>
        </div>
        <div class="field" id="sd-assignee-group-wrap" ${kind === "group" ? "" : "hidden"}>
          <label for="sd-assignee-group">Gruppe</label>
          <input id="sd-assignee-group" maxlength="120" placeholder="z. B. tool-runbooks" value="${existing && existing.assigneeKind === "group" ? escapeHtml(existing.assignee) : ""}">
        </div>
      </div>
      <div class="field-row">
        ${field(`<label for="sd-due-days">Frist je Durchlauf (Tage) *</label>`, `<input id="sd-due-days" type="number" min="1" max="365" required value="${existing && existing.dueDays ? existing.dueDays : 7}" aria-describedby="sd-due-hint">`)}
      </div>
      <p class="hint" id="sd-due-hint">Ein gestarteter Durchlauf ist so viele Tage nach dem Termin fällig und wird danach als überfällig gemeldet.</p>
      <label class="switch-line"><input type="checkbox" role="switch" id="sd-skip-open" ${!existing || existing.skipIfOpen ? "checked" : ""}> Nicht starten, solange der vorige Durchlauf desselben Kunden offen ist</label>
      <fieldset class="field-group">
        <legend>Kunden *</legend>
        <div class="pick-checks">
          ${activeCustomers().map((c) => `<label class="check"><input type="checkbox" name="sd-customer" value="${c.id}" ${existing && existing.customerIds.includes(c.id) ? "checked" : ""}> ${escapeHtml(c.name)}</label>`).join("") || `<p class="muted">Keine aktiven Kunden.</p>`}
        </div>
      </fieldset>
      <p id="sd-error" class="field-error" aria-live="polite"></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="sd-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `,
    { wide: true }
  );
  overlay.querySelector("#sd-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#sd-interval").addEventListener("change", (e) => {
    const weekly = e.target.value === "woechentlich";
    overlay.querySelector("#sd-weekday-row").hidden = !weekly;
    overlay.querySelector("#sd-day-row").hidden = weekly;
    overlay.querySelector("#sd-month-wrap").hidden = e.target.value !== "jaehrlich";
  });
  overlay.querySelector("#sd-kind").addEventListener("change", (e) => {
    const isGroup = e.target.value === "group";
    overlay.querySelector("#sd-assignee-user-wrap").hidden = isGroup;
    overlay.querySelector("#sd-assignee-group-wrap").hidden = !isGroup;
  });
  overlay.querySelector("#sched-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const errEl = overlay.querySelector("#sd-error");
    errEl.textContent = "";
    const intervalValue = overlay.querySelector("#sd-interval").value;
    const kindValue = overlay.querySelector("#sd-kind").value;
    const body = {
      interval: intervalValue,
      weekday: intervalValue === "woechentlich" ? Number(overlay.querySelector("#sd-weekday").value) : undefined,
      dayOfMonth: intervalValue === "woechentlich" ? undefined : Number(overlay.querySelector("#sd-day").value),
      month: intervalValue === "jaehrlich" ? Number(overlay.querySelector("#sd-month").value) : undefined,
      assigneeKind: kindValue,
      assignee: kindValue === "group" ? overlay.querySelector("#sd-assignee-group").value : overlay.querySelector("#sd-assignee-user").value,
      customerIds: [...overlay.querySelectorAll('input[name="sd-customer"]:checked')].map((el) => Number(el.value)),
      dueDays: Number(overlay.querySelector("#sd-due-days").value),
      skipIfOpen: overlay.querySelector("#sd-skip-open").checked,
    };
    const tplId = templateId || Number(overlay.querySelector("#sd-template").value);
    try {
      if (existing) await api(`/api/schedules/${existing.id}`, { method: "PATCH", body });
      else await api(`/api/templates/${tplId}/schedules`, { method: "POST", body });
      overlay.close();
      onSaved?.();
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
}

// --- Boot ----------------------------------------------------------------------------------------
// Kundenchip-Aktion "Runbook starten" zeigt auf https://runbooks.<d>/?customer=<uuid> (Suchparameter,
// kein Hash) — vor dem ersten Rendern in den Arbeitsablauf "Durchlauf anlegen" mit vorbelegtem
// Kunden umleiten, Vorlage wählt man im Dialog (Vorlagenwahl mit Kunde vorbelegt).
function redirectRootCustomerDeepLink() {
  const params = new URLSearchParams(location.search);
  const customer = params.get("customer");
  if (!customer || !isUuid(customer) || location.hash) return false;
  history.replaceState(null, "", location.pathname);
  location.hash = `#/runs/new?customer=${encodeURIComponent(customer)}`;
  return true;
}

(async function init() {
  wireTabs();
  window.addEventListener("hashchange", render);
  redirectRootCustomerDeepLink();
  try {
    me = await api("/api/me");
    if (me.isAdmin) document.getElementById("admin-link")?.classList.remove("hidden");
    if (window.stackPerms) window.stackPerms.init(me);
  } catch {}
  render();
})();
